import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Ledger} from '../packages/db/src/index.ts';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {MockHostedLeases} from '../apps/server/src/cloud-runner/mock-leases.ts';
import {MockHostedProvision} from '../apps/server/src/cloud-runner/mock-provision.ts';
import {proposeHostedPlan} from '../apps/server/src/cloud-runner/policy.ts';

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
  const leases=new MockHostedLeases(first,()=>now);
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
  const leases=new MockHostedLeases(db,()=>1000);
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
  const leases=new MockHostedLeases(connection,()=>now,true);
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
