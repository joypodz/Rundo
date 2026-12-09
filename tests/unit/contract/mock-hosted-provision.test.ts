import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Ledger} from '../../helpers/server/data/index.ts';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {createMockHostedLeases} from '../../helpers/server/mock-hosted-leases.ts';
import {MockHostedProvision} from '../../helpers/server/legacy-preview/cloud-runner/mock-provision.ts';
import {proposeHostedPlan} from '../../../apps/server/src/cloud-runner/policy.ts';

const who={tenant:'fixture',actor:'owner'},d=(c:string)=>c.repeat(64);
const base={principal:who,agentId:'fixed-mock',workspaceId:'isolated',templateId:'pinned'};
const policy={...base,revision:d('a'),imageDigest:d('b'),allowInteractive:false,limits:{seconds:60,maxCredits:120},creditsPerSecond:2};
const intent={...base,taskId:'fixture1',taskDigest:d('c'),cause:'schedule',mode:'readonly',limits:{seconds:60,maxCredits:120}};
const plan=proposeHostedPlan(intent,policy);
const approval={actionDigest:plan.actionDigest,decision:'approve',validUntil:60_000};
const observation={actionDigest:plan.actionDigest,imageDigest:plan.imageDigest,workspaceId:plan.workspaceId,
  mode:'readonly',network:'none',credentials:'none',snapshot:'none',expiresAt:58_000};

test('approved fixture starts once with no network or secrets, and expires at observed deadline',async t=>{
  const path=join(await mkdtemp(join(tmpdir(),'rundo-provision-')),'ledger.sqlite');
  const first=new DatabaseSync(path),second=new DatabaseSync(path);
  t.after(async()=>{first.close();second.close();await rm(join(path,'..'),{recursive:true,force:true});});
  let now=1000,calls=0;
  const leases=createMockHostedLeases(first,()=>now);
  const lease=leases.acquire(who,intent,policy,approval);
  const pending=Promise.withResolvers<object>();
  const provider=new MockHostedProvision(first,async(request,signal)=>{
    calls++;
    assert.deepEqual(request,{templateId:'pinned',agentId:'fixed-mock',imageDigest:d('b'),actionDigest:plan.actionDigest,workspaceId:'isolated',
      mode:'readonly',timeoutMs:60_000,expiresBy:61_000,allowInternetAccess:false,network:{allowPublicTraffic:false}});
    assert.equal(signal.aborted,false);
    return pending.promise;
  },()=>now);
  const restarted=new MockHostedProvision(second,async()=>{throw Error('must not recreate');},()=>now);
  const launch=provider.provision(who,lease.id,intent,policy,approval);
  assert.deepEqual(await restarted.provision(who,lease.id,intent,policy,approval),{state:'starting'});
  assert.equal(restarted.observe({...who,actor:'other'},lease.id),undefined);
  await assert.rejects(restarted.provision({...who,actor:'other'},lease.id,intent,policy,approval));
  pending.resolve({resourceId:'fixture_resource',observation});
  assert.deepEqual(await launch,{state:'ready',resourceId:'fixture_resource'});
  assert.deepEqual(restarted.observe(who,lease.id),{state:'ready',resourceId:'fixture_resource'});
  now=58_000;
  assert.deepEqual(restarted.observe(who,lease.id),{state:'review'});
  assert.equal(calls,1);
});

test('lost fixture acknowledgement and lease release cannot restore or retry a launch',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const leases=createMockHostedLeases(db,()=>1000);
  const lease=leases.acquire(who,intent,policy,approval);
  let calls=0;
  const provision=new MockHostedProvision(db,async()=>{
    calls++;leases.release(who,lease.id);
    throw Error('synthetic response lost');
  },()=>1000);
  assert.deepEqual(await provision.provision(who,lease.id,intent,policy,approval),{state:'review'});
  assert.deepEqual(await provision.provision(who,lease.id,intent,policy,approval),{state:'review'});
  assert.equal(calls,1);
});


test('task-bound resources require task approval and disappear at cancellation even without polling',async t=>{
  const root=await mkdtemp(join(tmpdir(),'rundo-provision-task-')),path=join(root,'ledger.sqlite');
  const ledger=new Ledger(path),connection=new DatabaseSync(path);
  t.after(async()=>{connection.close();ledger.close();await rm(root,{recursive:true,force:true});});
  const now=Date.now();
  const leases=createMockHostedLeases(connection,()=>now,true);
  const {task}=ledger.receive(who,{channel:'cli',installation:'fixture',thread:'hosted',messageId:randomUUID(),text:'fixed'},'preview-mock',60_000);
  const requested={...intent,taskId:task.id},approvedPlan=proposeHostedPlan(requested,policy);
  const decision={actionDigest:approvedPlan.actionDigest,decision:'approve',validUntil:now+30_000};
  const lease=leases.acquire(who,requested,policy,decision);
  const provision=leases.fixedProvision();
  await assert.rejects(provision.provision(who,lease.id,requested,policy,decision),/本地授权/);
  assert.equal(provision.observe(who,lease.id),undefined);
  ledger.decideApproval(who,task.id,{approvalId:task.approval!.id,actionDigest:task.approval!.actionDigest,decision:'approve'});
  const ready=await provision.provision(who,lease.id,requested,policy,decision);
  assert.equal(ready?.state,'ready');
  assert.equal(connection.prepare('SELECT count(*) AS n FROM mock_template_cache').get()?.n,1);
  assert.equal(ledger.flagCancel(who,task.id)?.state,'cancelled');
  leases.reap();
  assert.equal(leases.observe(who,lease.id)?.state,'released');
  assert.deepEqual(provision.observe(who,lease.id),{state:'review'});
  assert.throws(()=>leases.acquire(who,requested,policy,decision),/许可无法/);
});

test('Mock browser handoff is scoped, revision-fenced, durable and never opens a browser',async t=>{
  const {makeApp}=await import('../../helpers/server/legacy-preview/app.ts');
  const {MockDriver}=await import('../../helpers/agent-drivers/in-memory-driver.ts');
  const {ControlPlane}=await import('../../helpers/server/legacy-preview/control-plane.ts');
  const root=await mkdtemp(join(tmpdir(),'rundo-browser-rehearsal-')),path=join(root,'ledger.sqlite');
  const ledger=new Ledger(path);
  let connection=new DatabaseSync(path);
  t.after(async()=>{connection.close();ledger.close();await rm(root,{recursive:true,force:true});});
  let now=Date.now();
  let leases=createMockHostedLeases(connection,()=>now,true);
  const app=()=>makeApp(new ControlPlane(ledger,new MockDriver(),'preview-mock'),r=>({...who,actor:r.headers.get('x-fixture-actor')??who.actor}),
    undefined,undefined,undefined,false,undefined,false,false,undefined,leases);
  const {task}=ledger.receive(who,{channel:'web',installation:'preview',thread:'web-console',messageId:randomUUID(),text:'fixture'},'preview-mock',60_000);
  const requested={...intent,taskId:task.id},approvedPlan=proposeHostedPlan(requested,policy);
  const decision={actionDigest:approvedPlan.actionDigest,decision:'approve',validUntil:now+30_000};
  const lease=leases.acquire(who,requested,policy,decision),route='/v1/mock/hosted/leases/'+lease.id+'/browser-rehearsal';
  const request=(path:string,body?:unknown,actor=who.actor)=>app().request(path,{
    method:body===undefined?'GET':'POST',headers:{'content-type':'application/json','x-fixture-actor':actor},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  assert.equal((await request(route,{approved:true})).status,409);
  ledger.decideApproval(who,task.id,{approvalId:task.approval!.id,actionDigest:task.approval!.actionDigest,decision:'approve'});
  assert.equal((await leases.fixedProvision().provision(who,lease.id,requested,policy,decision))?.state,'ready');
  assert.equal((await request(route,{approved:true,url:'fixture-not-accepted'})).status,400);
  const first=await request(route,{approved:true});assert.equal(first.status,200);
  const issued=await first.json() as {id:string;state:string;revision:number;browserOpened:boolean;credentialsAccepted:boolean;mockOnly:boolean};
  assert.equal(issued.state,'pending');
  assert.equal(issued.revision,1);
  assert.equal(issued.browserOpened,false);
  assert.equal(issued.credentialsAccepted,false);
  assert.equal(issued.mockOnly,true);
  assert.equal((await request(route,undefined,'another')).status,404);
  const inbox=async(actor=who.actor)=>(await (await request('/v1/web/inbox',undefined,actor)).json() as {mockHandoffs:unknown[]}).mockHandoffs;
  const item={id:issued.id,taskId:task.id,leaseId:lease.id,state:'pending',revision:1};
  assert.deepEqual(await inbox(),[item]);
  assert.deepEqual(await inbox('another'),[]);
  const claim={handoffId:issued.id,revision:1,action:'claim'};
  assert.equal((await request(route+'/decision',{...claim,action:'resume'})).status,409);
  assert.equal((await request(route+'/decision',claim,'another')).status,404);
  const claimed=await (await request(route+'/decision',claim)).json();
  assert.deepEqual(await (await request(route+'/decision',claim)).json(),claimed);
  assert.equal((claimed as {revision:number}).revision,2);
  connection.close();connection=new DatabaseSync(path);leases=createMockHostedLeases(connection,()=>now,true);
  assert.deepEqual(await (await request(route)).json(),claimed);
  assert.deepEqual(await inbox(),[{...item,state:'held',revision:2}]);
  const resume={handoffId:issued.id,revision:2,action:'resume'};
  assert.equal((await request(route+'/decision',{...resume,otp:'synthetic-not-accepted'})).status,400);
  const resumed=await (await request(route+'/decision',resume)).json();
  assert.equal((resumed as {state:string}).state,'resumed');
  assert.deepEqual(await inbox(),[]);
  const second=ledger.receive(who,{channel:'web',installation:'preview',thread:'web-console',messageId:randomUUID(),text:'other fixture'},'preview-mock',60_000).task;
  const other={...intent,taskId:second.id};
  const otherDecision={...decision,actionDigest:proposeHostedPlan(other,policy).actionDigest};
  const otherLease=leases.acquire(who,other,policy,otherDecision);
  ledger.decideApproval(who,second.id,{approvalId:second.approval!.id,actionDigest:second.approval!.actionDigest,decision:'approve'});
  assert.equal((await leases.fixedProvision().provision(who,otherLease.id,other,policy,otherDecision))?.state,'ready');
  assert.equal((await request('/v1/mock/hosted/leases/'+otherLease.id+'/browser-rehearsal',{approved:true})).status,200);
  assert.equal((await inbox()).length,1);
  assert.equal((await request(route+'/decision',claim)).status,409);
  assert.equal(ledger.get(who,task.id)?.state,'queued');
  now=lease.expiresAt+1;
  assert.deepEqual(await inbox(),[]);
  const ended=await (await request(route)).json();
  assert.equal((ended as {state:string}).state,'ended');
  assert.equal((await request(route+'/decision',resume)).status,409);
  assert.equal((await request(route,{approved:true})).status,409);
});

test('HTTP hosted preflight preserves private, once-only rehearsal receipts, release and expiry',async t=>{
  const {mockHostedRoutes}=await import('../../helpers/server/legacy-preview/cloud-runner/mock-routes.ts');
  const {listenFixtureWeb}=await import('../../helpers/contract/loopback-web.ts');
  const root=await mkdtemp(join(tmpdir(),'rundo-hosted-http-')),path=join(root,'ledger.sqlite');
  const ledger=new Ledger(path),connection=new DatabaseSync(path);
  t.after(async()=>{connection.close();ledger.close();await rm(root,{recursive:true,force:true});});
  let now=Date.now();
  const leases=createMockHostedLeases(connection,()=>now,true);
  const app=mockHostedRoutes(c=>c.req.header('Authorization')==='Fixture'?who:{...who,actor:'other'},ledger,leases);
  const http=await listenFixtureWeb(app);
  t.after(()=>http.close());
  async function reserve(){
    const {task}=ledger.receive(who,{channel:'web',installation:'preview',thread:'local',messageId:randomUUID(),text:'fixture'},'preview-mock',60_000);
    const requested={taskId:task.id,seconds:10};
    const planned=await http.request('/v1/mock/hosted/plans',requested);
    assert.equal(planned.status,200);
    const {plan}=await planned.json() as {plan:{actionDigest:string}};
    const confirmed={...requested,approved:true,actionDigest:plan.actionDigest};
    const reserved=await http.request('/v1/mock/hosted/leases',confirmed);
    assert.equal(reserved.status,201);
    const {lease}=await reserved.json() as {lease:{id:string;expiresAt:number}};
    return {task,confirmed,lease,path:'/v1/mock/hosted/leases/'+lease.id};
  }
  const approve=(task:ReturnType<Ledger['receive']>['task'])=>
    ledger.decideApproval(who,task.id,{approvalId:task.approval!.id,actionDigest:task.approval!.actionDigest,decision:'approve'});
  const first=await reserve();
  const launch=first.path+'/provision';
  assert.equal((await http.request(launch,first.confirmed)).status,409);
  assert.equal((await http.request(launch,undefined,'Other')).status,404);
  approve(first.task);
  assert.equal((await http.request(launch,{...first.confirmed,operation:'fixture-status'})).status,400);
  const response=await http.request(launch,first.confirmed);
  assert.equal(response.status,200);
  const receipt=await response.json() as {resource:{state:string;resourceId:string};mockOnly:boolean;providerStarted:boolean};
  assert.equal(receipt.mockOnly,true);
  assert.equal(receipt.providerStarted,false);
  assert.equal(receipt.resource.state,'ready');
  assert.match(receipt.resource.resourceId,/^fixture_[a-f0-9-]{36}$/);
  assert.deepEqual(await (await http.request(launch,first.confirmed)).json(),receipt);
  assert.equal((await http.request(first.path+'/release',{},'Other')).status,404);
  assert.deepEqual(await (await http.request(launch)).json(),receipt);
  assert.equal((await http.request(first.path+'/release',{})).status,200);
  const reviewed={resource:{state:'review'},mockOnly:true,providerStarted:false};
  assert.deepEqual(await (await http.request(launch)).json(),reviewed);
  assert.deepEqual(await (await http.request(launch,first.confirmed)).json(),reviewed);
  const second=await reserve();
  approve(second.task);
  const later=second.path+'/provision';
  assert.equal((await http.request(later,second.confirmed)).status,200);
  now=second.lease.expiresAt;
  assert.deepEqual(await (await http.request(later)).json(),reviewed);
  assert.deepEqual(await (await http.request(later,second.confirmed)).json(),reviewed);
});
