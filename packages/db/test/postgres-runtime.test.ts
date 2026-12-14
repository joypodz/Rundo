import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {handoffSession,initialPromptWithRules,ownerGlobalRuleScope,prepareSessionHandoff,type HandoffRequest,type HandoffAdmission,type HandoffPlan} from '@rundo/core';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {postgresActivityPage} from '../src/runtime/postgres-activity.ts';
import {PostgresRuntimeRepository,postgresRuntimeMigration} from '../src/runtime/postgres.ts';

const owner={tenant:'fixture',actor:'owner'},other={tenant:'fixture',actor:'other'};
const first={channel:'web',installation:'runtime',thread:'direct',messageId:'one',text:'synthetic local input'} as const;

test('PostgreSQL production storage claims once and persists scoped confirmation without preview tables',async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(postgresRuntimeMigration);
  await pg.exec(postgresRuntimeMigration);
  const memoryId=randomUUID();
  const insert="INSERT INTO rundo_runtime_memories VALUES ($1,$2,$3,$4,$5,$6)";
  await pg.query(insert,['fixture','owner','workspace',memoryId,'synthetic rule',1000]);
  await assert.rejects(pg.query(insert,['fixture','owner','workspace',memoryId,'duplicate',1000]));
  await pg.query(insert,['fixture','other','workspace',memoryId,'different scope',1000]);
  await assert.rejects(pg.query(insert,['fixture','owner','',randomUUID(),'invalid scope',1000]));
  assert.deepEqual((await pg.query("SELECT body FROM rundo_runtime_memories WHERE tenant=$1 AND actor=$2 AND workspace=$3",
    ['fixture','owner','workspace'])).rows,[{body:'synthetic rule'}]);
  let clock=1000;
  const store=new PostgresRuntimeRepository(pg,()=>clock);
  const {task}=await store.receive(owner,first,'local-acp',100);
  const review=task.approval;
  assert.equal(review.state,'pending');
  assert.equal(await store.get(other,task.id),undefined);
  assert.equal((await store.receive(owner,first,'local-acp')).duplicate,true);
  await assert.rejects(store.receive(other,first,'local-acp'));
  assert.equal(await store.begin(owner,task.id),false);
  assert.equal(await store.decideApproval(other,task.id,{approvalId:review.id,actionDigest:review.actionDigest,decision:'approve'}),undefined);
  await store.decideApproval(owner,task.id,{approvalId:review.id,actionDigest:review.actionDigest,decision:'approve'});
  const claims=await Promise.all([store.begin(owner,task.id),store.begin(owner,task.id)]);
  assert.deepEqual(claims.sort(),[false,true]);
  assert.equal(await store.appendOutput(owner,task.id,'attached-one','m1','synthetic chunk'),true);
  assert.deepEqual(await store.readOutput(owner,task.id,0),[]);
  assert.equal(await store.recordUsage(owner,task.id,'wrong',{used:1,size:99}),true);
  assert.equal(await store.recordUsage(owner,task.id,'attached-one',{used:2,size:10}),true);
  assert.equal((await store.timeline(owner,task.id)).some(item=>item.kind==='output'),false);
  await store.flagCancel(owner,task.id);
  await store.attach(owner,task.id,'attached-one');
  const restarted=new PostgresRuntimeRepository(pg,()=>clock);
  assert.deepEqual(await restarted.readOutput(owner,task.id,0),[{seq:1,messageId:'m1',text:'synthetic chunk'}]);
  assert.deepEqual(await restarted.readOutput(other,task.id,0),[]);
  assert.equal((await restarted.sessionTree(owner,task.id))[0]?.contextUsed,2);
  assert.equal(await restarted.recordUsage(other,task.id,'attached-one',{used:1,size:2}),false);
  assert.equal(await restarted.recordUsage(owner,task.id,'attached-one',{used:3,size:2}),false);
  assert.deepEqual(await restarted.timeline(other,task.id),[]);
  assert.deepEqual((await restarted.timeline(owner,task.id)).map(item=>item.kind+'.'+item.state),[
    'task.queued','approval.pending','approval.approved','task.submitting','cancel.requested',
    'task.cancel_requested','output.attached',
  ]);
  assert.equal((await restarted.due('local-acp')).length,1);
  assert.equal((await restarted.get(owner,task.id))?.state,'cancel_requested');
  await restarted.finish(owner,task.id,'untrusted',{state:'succeeded',summary:'incorrect'});
  assert.equal((await restarted.get(owner,task.id))?.state,'cancel_requested');
  await restarted.finish(owner,task.id,'attached-one',{state:'cancelled'});
  assert.equal((await restarted.get(owner,task.id))?.state,'cancelled');
  assert.deepEqual((await pg.query<{tablename:string}>("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows
    .map(row=>row.tablename).sort(),['rundo_runtime_acp_prompt_permits','rundo_runtime_acp_rate_limits','rundo_runtime_acp_retirement_configs','rundo_runtime_acp_retirements','rundo_runtime_acp_retry_links','rundo_runtime_acp_selections','rundo_runtime_approvals','rundo_runtime_clock','rundo_runtime_context_usage','rundo_runtime_feishu_live_cards','rundo_runtime_feishu_review_bindings','rundo_runtime_feishu_reviews','rundo_runtime_final_receipts','rundo_runtime_handoff_launch_claims','rundo_runtime_handoffs','rundo_runtime_incomplete_output','rundo_runtime_intake_receipts','rundo_runtime_local_prompts','rundo_runtime_memories','rundo_runtime_memory_submission','rundo_runtime_operator_controls',
      'rundo_runtime_origin_inputs','rundo_runtime_origin_reminders','rundo_runtime_origin_routes','rundo_runtime_output',
      'rundo_runtime_preferences','rundo_runtime_reply_reviews','rundo_runtime_reported_spend','rundo_runtime_spend_limits','rundo_runtime_task_workspaces','rundo_runtime_tasks','rundo_runtime_timeline','rundo_runtime_tool_activity',
      'rundo_runtime_web_catalog','rundo_runtime_web_extensions','rundo_runtime_web_page_state','rundo_runtime_web_subjects','rundo_runtime_work_index']);

  const preferences={revision:0,mode:'direct',pane:'browser'} as const;
  const competing=await Promise.all([
    store.savePreferences(owner,preferences),
    restarted.savePreferences(owner,{...preferences,pane:'artifacts'}),
  ]);
  assert.equal(competing.filter(Boolean).length,1);
  assert.equal((await restarted.preferences(owner)).revision,1);
  assert.deepEqual(await restarted.preferences(other),{revision:0,mode:'direct',pane:'session'});
  const fenced=(await store.receive(owner,{...first,messageId:'fenced-output'},'local-acp')).task;
  await store.decideApproval(owner,fenced.id,{approvalId:fenced.approval.id,actionDigest:fenced.approval.actionDigest,decision:'approve'});
  assert.equal(await store.begin(owner,fenced.id),true);
  assert.equal(await store.appendOutput(owner,fenced.id,'unattached','m1','never exposed'),true);
  await store.attach(owner,fenced.id,'attached');
  assert.equal((await store.timeline(owner,fenced.id)).some(item=>item.kind==='output'),false);
  assert.equal(await store.appendOutput(owner,fenced.id,'attached','m2','now visible'),true);
  assert.equal((await store.timeline(owner,fenced.id)).filter(item=>item.kind==='output').length,1);
  const next=(await store.receive(owner,{...first,messageId:'two'},'local-acp',100)).task;
  await store.decideApproval(owner,next.id,{approvalId:next.approval.id,actionDigest:next.approval.actionDigest,decision:'approve'});
  clock=1100;
  assert.equal(await store.begin(owner,next.id),false);
  clock=1001;
  assert.equal(await store.begin(owner,next.id),false);
  assert.equal((await store.get(owner,next.id))?.approval.state,'expired');
});

test('the optional production PostgreSQL app runs the direct task API against a synthetic ACP process',async t=>{
  // The clean gate also runs this case alone with the verification hook, before importing the app.
  if(process.env.RUNDO_PROOF_POSTGRES_IMPORTS==='1')
    await import(new URL('../../../scripts/guard-production-imports.mjs',import.meta.url).href);
  const {mkdtemp,realpath,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {fileURLToPath}=await import('node:url');
  const {createPostgresRuntimeApp}=await import('../../../apps/server/src/runtime/postgres-app.ts');
  const {listenRuntimeLoopback}=await import('../../../apps/server/src/runtime/loopback.ts');
  const pg=new PGlite();
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-postgres-runtime-')));
  const executable=await realpath(process.execPath);
  const peer=fileURLToPath(new URL('../../../tests/helpers/acp-v2-session-peer.mjs',import.meta.url));
  const token='ab'.repeat(32);
  let close:()=>Promise<void>=async()=>{};
  t.after(async()=>{try{await close();}finally{await pg.close();await rm(root,{recursive:true,force:true});}});
  await pg.exec(postgresRuntimeMigration);
  const runtime=createPostgresRuntimeApp({store:pg,owner,ownerToken:token,driverId:'local-acp',hooks:{
    async bind(_who,task){return {agent:{executable,cwd:root,args:[peer,'ready',task.id+':start']},
      grant:{owner:owner.actor,workspace:'fixture',root},current:()=>true};},
    onText(){},
    async reconcileResult(_task,evidence){if(evidence.stopReason==='end_turn')return {state:'succeeded',summary:'fixture verified'};},
  }});
  close=runtime.close;
  const server=await listenRuntimeLoopback(runtime);
  close=server.close;
  const base='/v1/runtime/tasks';
  const request=(route:string,body?:object)=>fetch(server.url+route,{method:body?'POST':'GET',
    headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},
    body:body?JSON.stringify(body):undefined});
  assert.equal((await request(base,{messageId:randomUUID(),text:'synthetic approved text',mode:'orchestrate'})).status,409);
  const created=await request(base,{messageId:randomUUID(),text:'synthetic approved text'});
  assert.equal(created.status,201);
  const {task}=await created.json() as {task:{id:string;approval:{id:string;actionDigest:string}}};
  const route=base+'/'+task.id;
  assert.equal((await request(route+'/approval',{
    approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve',
  })).status,200);
  let final=false;
  for(let i=0;i<40;i++){
    const now=await (await request(route)).json() as {task:{state:string}};
    if(now.task.state==='succeeded'){final=true;break;}
    await new Promise(resolve=>setTimeout(resolve,75));
  }
  assert.equal(final,true);
  const settings=await fetch(server.url+base+'/preferences',{method:'PUT',
    headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},
    body:JSON.stringify({revision:0,mode:'direct',pane:'browser'})});
  assert.equal(settings.status,200);
  assert.deepEqual(await (await request(base+'/preferences')).json(),{preferences:{revision:1,mode:'direct',pane:'browser'}});
  const timeline=await (await request(route+'/timeline')).json() as {items:{state:string}[];toolSummary:{kind:string;status:string;count:number}[]};
  assert.equal(timeline.items.at(-1)?.state,'succeeded');
  assert.ok(timeline.items.some(item=>item.state==='attached'));
  assert.deepEqual(timeline.toolSummary,[{kind:'read',status:'failed',count:1},{kind:'search',status:'completed',count:1}]);
  assert.ok(!JSON.stringify(timeline).includes('fixture sensitive text'));
  const tree=await (await request(route+'/tree')).json() as {nodes:{id:string;elapsedMs:number|null;contextUsed:number|null;contextSize:number|null}[]};
  assert.equal(tree.nodes[0]?.id,task.id);
  assert.equal(tree.nodes[0]?.contextUsed,104);
  assert.equal(tree.nodes[0]?.contextSize,16384);
  const cost=await (await request(base+'/reported-spend')).json() as {dayUtc:string;usdMicros:number|null};
  assert.equal(cost.usdMicros,420_000);
  const setLimit=(revision:number,limitCents:number|null)=>fetch(server.url+base+'/spend-limit',{method:'PUT',
    headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},
    body:JSON.stringify({revision,limitCents})});
  assert.deepEqual(await (await setLimit(0,42)).json(),{revision:1,limitCents:42});
  assert.equal((await setLimit(0,null)).status,409);
  const queued=await (await request(base,{messageId:randomUUID(),text:'queued by reported limit'})).json() as {task:typeof task};
  const blockedRoute=base+'/'+queued.task.id;
  assert.equal((await request(blockedRoute+'/approval',{
    approvalId:queued.task.approval.id,actionDigest:queued.task.approval.actionDigest,decision:'approve',
  })).status,200);
  assert.equal((await (await request(blockedRoute)).json() as {task:{state:string}}).task.state,'queued');
  assert.deepEqual(await (await setLimit(1,null)).json(),{revision:2,limitCents:null});
  assert.match(cost.dayUtc,/^20[0-9]{2}-[0-9]{2}-[0-9]{2}$/);
  assert.ok(typeof tree.nodes[0]?.elapsedMs==='number'&&tree.nodes[0].elapsedMs>=0);

  assert.deepEqual(await (await request(route+'/output')).json(),{
    chunks:[{seq:1,messageId:'fixture-agent',text:'fixture output'}],nextAfter:1,
  });
});

test('PostgreSQL wake hints are empty and delivered only after an approval or cancellation commits',async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(postgresRuntimeMigration);
  const hints:string[]=[];
  const stop=await pg.listen('rundo_runtime_public',payload=>hints.push(payload));
  try{
    const store=new PostgresRuntimeRepository(pg,()=>1000);
    const {task}=await store.receive(owner,{...first,messageId:'hint'},'local-acp');
    const after=()=>new Promise<void>(resolve=>setImmediate(resolve));
    await after();
    assert.deepEqual(hints,[]);
    await assert.rejects(pg.transaction(async tx=>{
      await tx.query("UPDATE rundo_runtime_approvals SET state='approved' WHERE task_id=$1",[task.id]);
      throw Error('fixture rollback');
    }),/fixture rollback/);
    await after();
    assert.deepEqual(hints,[]);
    await store.decideApproval(owner,task.id,{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'});
    await after();
    assert.deepEqual(hints,['']);
    await store.flagCancel(owner,task.id);
    await after();
    assert.deepEqual(hints,['','']);
  }finally{await stop();}
});

test('optional PostgreSQL runtime scopes immutable artifacts, notes, capsules and accepted text changes',async t=>{
  const {PostgresRuntimeArtifacts,postgresArtifactsMigration}=await import('../src/runtime/postgres-artifacts.ts');
  const {createPostgresRuntimeApp}=await import('../../../apps/server/src/runtime/postgres-app.ts');
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(postgresRuntimeMigration);
  await pg.exec(postgresArtifactsMigration);
  await pg.exec(postgresArtifactsMigration);
  const report='📎 immutable report';
  const docs=new Map([['report.md',report],['app.ts','first\nkeep\nlast\n'],
    ['change.diff','--- a/app.ts\n+++ b/app.ts\n@@ -1 +1 @@\n-first\n+new\n@@ -3 +3 @@\n-last\n+changed\n']]);
  const ledger=new PostgresRuntimeRepository(pg),storage=new PostgresRuntimeArtifacts(pg);
  const token='f4'.repeat(32),driverId='local-acp';
  const runtime=createPostgresRuntimeApp({store:pg,owner,ownerToken:token,driverId,memoryWorkspace:'artifact-workspace',hooks:{async bind(){return undefined;},onText(){}},
    async readArtifact(name){const text=docs.get(name);if(!text)throw Error('fixture not found');return {name,text};}});
  try{
    const mine=(await ledger.receive(owner,{...first,messageId:'artifact-own'},driverId)).task;
    const theirs=(await ledger.receive(other,{...first,messageId:'artifact-hidden'},driverId)).task;
    const hidden=await storage.save(other,theirs.id,{name:'other.md',text:'private fixture'});
    assert.deepEqual(await storage.list(owner,theirs.id),[]);
    assert.equal(await storage.read(owner,theirs.id,hidden!.id),undefined);
    const base='/v1/runtime/tasks',url=base+'/'+mine.id+'/artifacts';
    const request=(path:string,body?:object)=>runtime.app.request(path,{method:body?'POST':'GET',
      headers:{authorization:'Bearer rundo-owner-'+token},body:body?JSON.stringify(body):undefined});
    async function capture(relativePath:string){
      const response=await request(url,{relativePath});assert.equal(response.status,200);
      return (await response.json() as {item:{id:string;sha256:string;name:string}}).item;
    }
    const [item,replay]=await Promise.all([capture('report.md'),capture('report.md')]);assert.equal(item.id,replay.id);
    docs.set('report.md','changed after import');
    assert.equal((await (await request(url+'/'+item.id)).json() as {item:{text:string}}).item.text,report);
    const annotation={id:randomUUID(),sha256:item.sha256,start:0,end:2,comment:'exact note'};
    const notes=url+'/'+item.id+'/notes';
    assert.equal((await request(notes,{...annotation,end:1})).status,409);
    assert.equal((await request(notes,annotation)).status,201);
    assert.equal((await request(notes,annotation)).status,200);
    assert.equal((await request(notes,{...annotation,comment:'different'})).status,409);
    assert.deepEqual(await (await request(notes)).json(),{items:[{...annotation,quote:'📎'}]});
    assert.deepEqual(await ledger.listMemoryRules(owner,'artifact-workspace'),[]);
    assert.equal((await request(notes+'/'+annotation.id+'/remember',{sha256:'0'.repeat(64)})).status,409);
    assert.equal((await request(notes+'/'+annotation.id+'/remember',{sha256:item.sha256})).status,201);
    assert.equal((await request(notes+'/'+annotation.id+'/remember',{sha256:item.sha256})).status,409);
    const registered=await (await request(base+'/context-capsules')).json() as {items:{id:string}[]};
    assert.deepEqual(registered.items.map(entry=>entry.id),[item.id]);
    const selected={messageId:randomUUID(),text:'use selected context',capsules:[{artifactId:item.id,taskId:mine.id,sha256:item.sha256}]};
    assert.equal((await request(base,selected)).status,201);
    assert.equal((await request(base,selected)).status,200);
    const basis=await capture('app.ts'),diff=await capture('change.diff');
    const diffRoot=url+'/'+diff.id+'/diff';
    const correction='Review configuration defaults before rewriting.';
    assert.equal((await request(diffRoot+'/remember',{sha256:diff.sha256,body:correction})).status,201);
    assert.deepEqual(await (await request(base+'/'+mine.id+'/accepted-diffs')).json(),{items:[]});
    const next=await (await request(base,{messageId:randomUUID(),text:'Use author preferences'})).json() as {task:{id:string}};
    const preview=await (await request(base+'/'+next.task.id)).json() as {task:{promptReview:{text:string}}};
    assert.match(preview.task.promptReview.text,/exact note/);
    assert(preview.task.promptReview.text.includes(correction));
    assert(!preview.task.promptReview.text.includes('📎'));
    assert.equal((await request(base+'/'+theirs.id+'/artifacts/'+hidden!.id+'/diff/remember',{sha256:hidden!.sha256,body:'foreign'})).status,404);
    const {patch}=await (await request(diffRoot)).json() as {patch:{hunks:{id:string}[]}};
    const selection={baseId:basis.id,hunks:[patch.hunks[1]!.id]};
    const {item:approved}=await (await request(diffRoot+'/review',selection)).json() as {item:{digest:string;text:string}};
    assert.equal(approved.text,'first\nkeep\nchanged\n');
    assert.equal((await request(diffRoot+'/accept',{...selection,digest:'0'.repeat(64)})).status,409);
    assert.equal((await request(diffRoot+'/accept',{...selection,digest:approved.digest})).status,201);
    assert.equal((await request(diffRoot+'/accept',{...selection,digest:approved.digest})).status,200);
    const saved=await (await request(base+'/'+mine.id+'/accepted-diffs/'+approved.digest)).json() as {item:{text:string}};
    assert.equal(saved.item.text,'first\nkeep\nchanged\n');
    assert.equal((await request(base+'/'+theirs.id+'/accepted-diffs/'+approved.digest)).status,404);
  }finally{await runtime.close();}
});

test('optional PostgreSQL runtime presents and consumes a live, exact local read approval',async t=>{
  const {mkdtemp,realpath,rm,writeFile}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {fileURLToPath}=await import('node:url');
  const {createPostgresRuntimeApp}=await import('../../../apps/server/src/runtime/postgres-app.ts');
  const {listenRuntimeLoopback}=await import('../../../apps/server/src/runtime/loopback.ts');
  const pg=new PGlite(),root=await realpath(await mkdtemp(join(tmpdir(),'rundo-pg-read-review-')));
  let close:()=>Promise<void>=async()=>{};
  t.after(async()=>{try{await close();}finally{await pg.close();await rm(root,{recursive:true,force:true});}});
  await pg.exec(postgresRuntimeMigration);
  await writeFile(join(root,'approval.txt'),'synthetic private report');
  const executable=await realpath(process.execPath),token='af'.repeat(32),driverId='local-acp';
  const peer=fileURLToPath(new URL('../../../tests/helpers/acp-v2-session-peer.mjs',import.meta.url));
  const runtime=createPostgresRuntimeApp({store:pg,owner,ownerToken:token,driverId,enableReadReview:true,hooks:{
    async bind(_who,task){return {agent:{executable,cwd:root,args:[peer,'permission',task.id+':start']},
      grant:{owner:owner.actor,workspace:'fixture',root},current:()=>true};},
    onText(){},
    async reconcileResult(_task,evidence){if(evidence.stopReason==='end_turn')return {state:'succeeded',summary:'fixture verified'};},
  }});
  close=runtime.close;
  const server=await listenRuntimeLoopback(runtime);close=server.close;
  const base='/v1/runtime/tasks';
  const request=(route:string,body?:object,authorization='Bearer rundo-owner-'+token)=>fetch(server.url+route,{
    method:body?'POST':'GET',headers:{authorization},body:body?JSON.stringify(body):undefined});
  const added=await request(base,{messageId:randomUUID(),text:'synthetic approved text'});
  const {task}=await added.json() as {task:{id:string;approval:{id:string;actionDigest:string}}};
  const route=base+'/'+task.id;
  assert.equal((await request(route+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'})).status,200);
  const read=route+'/read-approval';
  let ticket:{id:string;path:string}|undefined;
  for(let i=0;i<40&&!ticket;i++){
    const response=await request(read);
    if(response.ok)ticket=(await response.json() as {ticket:{id:string;path:string}}).ticket;
    if(!ticket)await new Promise(r=>setTimeout(r,75));
  }
  assert.equal(ticket?.path,join(root,'approval.txt'));
  assert.equal((await request(read,{id:ticket!.id,decision:'approve'},'fixture rejected')).status,401);
  assert.equal((await request(read,{id:randomUUID(),decision:'approve'})).status,409);
  assert.equal((await request(read,{id:ticket!.id,decision:'approve'})).status,200);
  assert.ok([404,409].includes((await request(read,{id:ticket!.id,decision:'approve'})).status));
  let final:string|undefined;
  for(let i=0;i<40&&final!=='succeeded';i++){
    final=(await (await request(route)).json() as {task:{state:string}}).task.state;
    if(final!=='succeeded')await new Promise(r=>setTimeout(r,75));
  }
  assert.equal(final,'succeeded');
});

test('registered channel ingress uses the same approval gate and private projection in PostgreSQL',async t=>{
  const {createPostgresRuntimeApp}=await import('../../../apps/server/src/runtime/postgres-app.ts');
  const pg=new PGlite();t.after(()=>pg.close());
  await pg.exec(postgresRuntimeMigration);
  const token='bb'.repeat(32),driverId='local-acp',webhookSecret='synthetic_no_real_telegram_credential';
  const runtime=createPostgresRuntimeApp({store:pg,owner,ownerToken:token,driverId,
    telegram:{installation:'local-fixture',user:'6543',chat:'6543',topic:'0',bot:'fixturebot',webhookSecret},
    hooks:{async bind(){throw Error('fixture task must not start');},onText(){}}});
  try{
    const admitted=await runtime.app.request('/v1/runtime/channels/telegram/events',{method:'POST',
      headers:{'x-telegram-bot-api-secret-token':webhookSecret},
      body:JSON.stringify({update_id:192,message:{message_id:6,chat:{id:6543,type:'private'},from:{id:6543,is_bot:false},
        text:'/rundo PostgreSQL fixture only',entities:[{type:'bot_command',offset:0,length:6}]}})});
    assert.equal(admitted.status,200);
    const headers={authorization:'Bearer rundo-owner-'+token},base='/v1/runtime/tasks';
    const {items}=await (await runtime.app.request(base,{headers})).json() as {items:{id:string;source:string;attention:string}[]};
    assert.equal(items.length,1);
    assert.equal(items[0]?.source,'telegram');
    assert.equal(items[0]?.attention,'task');
    assert.ok(!JSON.stringify(items).includes('PostgreSQL fixture only'));
    const details=await (await runtime.app.request(base+'/'+items[0]!.id,{headers})).json() as
      {task:{externalRequest:{source:string;text:string};approval:{state:string}}};
    assert.deepEqual(details.task.externalRequest,{source:'telegram',text:'PostgreSQL fixture only'});
    assert.equal(details.task.approval.state,'pending');
    assert.equal(await runtime.pump(),0);
  }finally{await runtime.close();}
});

test('PostgreSQL terminal reply reservations survive repeated owners and uncertain provider responses',async t=>{
  const {pgStatusDelivery,postgresStatusDeliveryMigration}=await import('../src/runtime/status-delivery.ts');
  const pg=new PGlite();t.after(()=>pg.close());
  await pg.exec(postgresRuntimeMigration);
  await pg.exec(postgresStatusDeliveryMigration);
  await pg.exec(postgresStatusDeliveryMigration);
  const ledger=new PostgresRuntimeRepository(pg),runtime=pgStatusDelivery(pg);
  const {task}=await ledger.receive(owner,{...first,channel:'telegram',installation:'telegram-live-fixture',
    messageId:'pending-status',thread:'45:0:67'},'local-acp');
  assert.equal(await runtime.reserve(owner,task),false);
  assert.equal(await runtime.reserveReview(other,task,Date.now()),false);
  assert.equal(await runtime.reserveReview(owner,task,task.approval.expiresAt),false);
  assert.equal(await runtime.reserveReview(owner,{...task,approval:{...task.approval,actionDigest:'0'.repeat(64)}},Date.now()),false);
  assert.deepEqual((await Promise.all([runtime.reserveReview(owner,task,Date.now()),
    runtime.reserveReview(owner,task,Date.now())])).sort(),[false,true]);
  await runtime.settle(owner,task.id,'sent','approval');
  assert.equal(await runtime.view(owner,task.id,'approval'),'sent');
  assert.equal(await runtime.view(owner,task.id),undefined);
  await ledger.decideApproval(owner,task.id,{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'});
  await ledger.begin(owner,task.id);await ledger.attach(owner,task.id,'fixture-run');
  await ledger.finish(owner,task.id,'fixture-run',{state:'succeeded',summary:'private fixture'});
  const terminal=(await ledger.get(owner,task.id))!;
  assert.equal(await runtime.reserve(other,terminal),false);
  assert.equal(await runtime.reserve(owner,{...terminal,thread:'different'}),false);
  const takes=await Promise.all([runtime.reserve(owner,terminal),runtime.reserve(owner,terminal)]);
  assert.deepEqual(takes.sort(),[false,true]);
  await runtime.settle(other,task.id,'sent');
  assert.equal(await runtime.view(owner,task.id),'reserved');
  await runtime.settle(owner,task.id,'review');
  const restarted=pgStatusDelivery(pg);
  assert.equal(await restarted.view(owner,task.id),'review');
  assert.equal(await restarted.reserve(owner,terminal),false);
  assert.equal(await restarted.reserveRollback(owner,terminal),false);
  const {task:feishu}=await ledger.receive(owner,{...first,channel:'feishu',installation:'feishu-live-fixture',
    messageId:'pending-rollback',thread:'oc_fixture:om_fixture'},'local-acp');
  assert.equal(await restarted.reserveRollback(owner,feishu),false);
  await ledger.decideApproval(owner,feishu.id,{approvalId:feishu.approval.id,actionDigest:feishu.approval.actionDigest,decision:'approve'});
  await ledger.begin(owner,feishu.id);await ledger.attach(owner,feishu.id,'fixture-feishu-run');
  await ledger.finish(owner,feishu.id,'fixture-feishu-run',{state:'succeeded',summary:'private fixture'});
  const finished=(await ledger.get(owner,feishu.id))!;
  assert.equal(await restarted.reserveRollback(other,finished),false);
  assert.equal(await restarted.reserveRollback(owner,{...finished,thread:'different'}),false);
  assert.deepEqual((await Promise.all([restarted.reserveRollback(owner,finished),runtime.reserveRollback(owner,finished)])).sort(),[false,true]);
  await restarted.settle(owner,feishu.id,'sent','rollback');
  assert.equal(await runtime.view(owner,feishu.id,'rollback'),'sent');
  assert.equal(await runtime.view(owner,feishu.id,'status'),undefined);

  assert.equal(await restarted.view(other,task.id),undefined);
});

test('PostgreSQL hosted plugin worker waits for owner approval and records only an attached receipt',async t=>{
  const {createPostgresRuntimeApp}=await import('../../../apps/server/src/runtime/postgres-app.ts');
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(postgresRuntimeMigration);
  const token='c3'.repeat(32),calls:string[]=[];
  const runtime=createPostgresRuntimeApp({store:pg,owner,ownerToken:token,driverId:'plugin-hosted-fixture',
    hostedPlugin:{name:'fixture:hosted',driver:{
      capabilities:{protocolVersion:1,execution:'hosted',recoveryLookup:false,cancellation:false},
      async start(request,principal){
        assert.deepEqual(principal,owner);
        calls.push(request.prompt);return {externalId:'fixture-started'};
      },
      async getStatus(externalId){
        assert.equal(externalId,'fixture-started');return {state:'succeeded',summary:'synthetic PostgreSQL receipt'};
      },
    }}});
  t.after(()=>runtime.close());
  const call=(path:string,body?:object)=>runtime.app.request('/v1/runtime/tasks'+path,{
    method:body?'POST':'GET',headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},
    body:body?JSON.stringify(body):undefined,
  });
  const draft=await call('',{messageId:randomUUID(),text:'synthetic hosted request'});
  assert.equal(draft.status,201);
  const {task}=await draft.json() as {task:{id:string;approval:{id:string;actionDigest:string}}};
  await runtime.pump();assert.deepEqual(calls,[]);
  const approved=await call('/'+task.id+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'});
  assert.equal(approved.status,200);
  await runtime.pump();await runtime.pump();
  assert.deepEqual(calls,['synthetic hosted request']);
  const response=await call('/'+task.id);
  const {task:finished}=await response.json() as {task:{state:string;executionSummary:string}};
  assert.equal(finished.state,'succeeded');
  assert.equal(finished.executionSummary,'synthetic PostgreSQL receipt');
});


test('PostgreSQL snapshots one owner workspace and replays the original task after memory removal',async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(postgresRuntimeMigration);
  const store=new PostgresRuntimeRepository(pg,()=>1000);
  const rule=await store.addMemoryRule(owner,'scope-one','approved synthetic preference');
  const global=await store.addMemoryRule(owner,ownerGlobalRuleScope,'approved global preference');
  assert.ok(rule&&global);
  await store.addMemoryRule(other,ownerGlobalRuleScope,'other owner global');
  await store.addMemoryRule(owner,'scope-two','other workspace retained');
  await store.addMemoryRule(other,'scope-one','other owner retained');
  const event={...first,messageId:'memory-test'};
  const mode={workspace:'scope-one',mode:'direct',applyMemories:true} as const;
  const {task}=await store.receive(owner,event,'local-acp',900_000,mode);
  assert.equal(task.text,initialPromptWithRules(event.text,[global],[rule]));
  assert.match(task.text,/^全局规则/);
  assert.ok(!task.text.includes(global.id));
  assert.doesNotMatch(task.text,/other workspace|other owner/);
  assert.equal(await store.removeMemoryRule(other,'scope-one',rule.id),false);
  assert.equal(await store.removeMemoryRule(owner,'scope-one',rule.id),true);
  assert.equal(await store.removeMemoryRule(owner,'scope-one',global.id),false);
  assert.equal(await store.removeMemoryRule(owner,ownerGlobalRuleScope,global.id),true);
  const retry=await store.receive(owner,event,'local-acp',900_000,mode);
  assert.equal(retry.duplicate,true);
  assert.deepEqual(retry.task,task);
  await assert.rejects(store.receive(owner,{...event,text:'changed'},'local-acp',900_000,mode));
  const later=await store.receive(owner,{...event,messageId:'without-memory'},'local-acp',900_000,mode);
  assert.equal(later.task.text,event.text);
});

test('PostgreSQL operator controls use an owner-scoped revision fence',async t=>{
  const {postgresOperatorControls}=await import('../../../apps/server/src/runtime/operator-controls.ts');
  const db=new PGlite();t.after(()=>db.close());
  const controls=postgresOperatorControls(db);
  const input={revision:0,pauseStarts:true,pausedChannels:['slack'] as const};
  const one=await controls.save(owner,{...input,pausedChannels:[...input.pausedChannels]});
  assert.deepEqual(one,{...input,revision:1});
  assert.equal(await controls.save(owner,{...input,pausedChannels:[]}),undefined);
  assert.deepEqual(await postgresOperatorControls(db).read(owner),one);
  assert.deepEqual(await controls.read(other),{revision:0,pauseStarts:false,pausedChannels:[]});
});

test('PostgreSQL device tunnel fences lease scope and survives competing retries, revocation and clock rollback',async t=>{
  const {PostgresTunnelStore,postgresTunnelMigration}=await import('../src/tunnel/postgres.ts');
  const pg=new PGlite();t.after(()=>pg.close());
  await pg.exec(postgresTunnelMigration);await pg.exec(postgresTunnelMigration);
  let now=1000;
  const primary=new PostgresTunnelStore(pg,()=>now),replica=new PostgresTunnelStore(pg,()=>now);
  const scope={nodeId:'device',leaseId:randomUUID()},otherScope={...scope,leaseId:randomUUID()};
  const token='45'.repeat(32),otherToken='46'.repeat(32);
  const allocations=await Promise.allSettled([primary.grant(scope,token,owner),replica.grant(otherScope,otherToken,other)]);
  const [winner]=(await pg.query<{lease:string}>('SELECT lease FROM tunnel_leases')).rows;
  assert.equal(allocations.filter(x=>x.status==='fulfilled').length,1);
  const active=winner.lease===scope.leaseId?scope:otherScope;
  const identity=active===scope?owner:other,foreign=identity===owner?other:owner;
  const activeToken=active===scope?token:otherToken;
  const authorization='Bearer '+activeToken;
  const lease=await replica.authenticate(authorization);
  assert(lease&&await lease.valid());
  assert.deepEqual(await primary.ownerStatus(foreign),[]);
  assert.deepEqual(await primary.ownerStatus(identity),[{...active,expiresAt:181000,lastSeen:1000,observedAgeMs:0}]);
  assert.equal(await primary.revoke(active,foreign),false);
  const taskId=randomUUID(),requestId=randomUUID();
  const command={owner:identity,requestId};
  assert.equal(await primary.append(active,'TASK_CANCEL',taskId,{owner:foreign,requestId}),undefined);
  assert.deepEqual(await Promise.all([primary.append(active,'TASK_CANCEL',taskId,command),replica.append(active,'TASK_CANCEL',taskId,command)]),[1,1]);
  assert.equal(await replica.append(active,'TASK_DISPATCH',taskId,command),undefined);
  assert.deepEqual(await replica.after(active,0),[{seq:1,kind:'TASK_CANCEL',taskId}]);
  assert.equal(await replica.after(active,2),undefined);
  const events=[{seq:1,kind:'accepted',taskId},{seq:2,kind:'finished',taskId}] as const;
  assert.equal(await primary.accept(active,[{...events[0],taskId:randomUUID()}]),undefined);
  assert.equal(await primary.accept(active,[events[1]]),undefined);
  assert.deepEqual(await Promise.all([primary.accept(active,events),replica.accept(active,events)]),[2,2]);
  assert.equal(await primary.accept(active,[{...events[0],kind:'refused'}]),undefined);
  assert.equal(await primary.accept(active,[events[1],{...events[1],seq:3}]),undefined);
  assert.equal(await primary.accept(active,[{seq:3,kind:'running',taskId}]),undefined);
  assert.equal(await primary.append(active,'TASK_DISPATCH',taskId,{owner:identity,requestId:randomUUID()}),2);
  const observed=[{seq:3,kind:'running',taskId},{seq:4,kind:'failed',taskId}] as const;
  assert.equal(await primary.accept(active,observed),4);
  assert.equal(await replica.accept(active,observed),4);
  assert.equal(await replica.accept(active,[{seq:5,kind:'running',taskId}]),5);
  assert.deepEqual(await replica.ownerTaskStatus(identity,active,taskId),{lastReceipt:'accepted',lastReportedState:'failed',lastSeen:1000});
  assert.equal(await replica.ownerTaskStatus(foreign,active,taskId),undefined);

  now=181000;
  assert.equal(await lease.valid(),false);
  now=1100;
  assert.equal(await primary.authenticate(authorization),undefined);
  assert.deepEqual(await primary.ownerStatus(identity),[]);
  assert.equal((await pg.query('SELECT seq FROM tunnel_events')).rows.length,0);
  assert.equal((await pg.query('SELECT token_hash FROM tunnel_leases')).rows.length,1);
  assert(!JSON.stringify((await pg.query('SELECT token_hash FROM tunnel_leases')).rows).includes(activeToken));
  await assert.rejects(replica.grant({...active,leaseId:randomUUID()},activeToken,identity));
  const renewed={...active,leaseId:randomUUID()},renewedToken='47'.repeat(32);
  await primary.grant(renewed,renewedToken,identity);
  assert.equal(await primary.ownerTaskStatus(identity,renewed,taskId),undefined);
  const terminal=[{seq:1,kind:'succeeded',taskId}] as const;
  assert.equal(await primary.accept(renewed,terminal),undefined);
  assert.equal(await replica.append(renewed,'TASK_OBSERVE',taskId,{owner:foreign,requestId:randomUUID()}),undefined);
  assert.equal(await replica.append(renewed,'TASK_OBSERVE',taskId,{owner:identity,requestId:randomUUID()}),1);
  assert.equal(await primary.accept(renewed,terminal),1);
  assert.deepEqual(await primary.ownerTaskStatus(identity,renewed,taskId),{lastReceipt:null,lastReportedState:'succeeded',lastSeen:null});
  assert.equal(await primary.ownerTaskStatus(identity,active,taskId),undefined);
});

test('PostgreSQL production app forwards an owner-bound SSE command and acknowledges matching POST once',async t=>{
  const {createPostgresRuntimeApp}=await import('../../../apps/server/src/runtime/postgres-app.ts');
  const {postgresTunnelMigration}=await import('../src/tunnel/postgres.ts');
  const pg=new PGlite();
  await pg.exec(postgresRuntimeMigration);await pg.exec(postgresTunnelMigration);
  const ownerToken='17'.repeat(32),driverId='local-acp';
  const runtime=createPostgresRuntimeApp({store:pg,owner,ownerToken,driverId,enableTunnel:true,hooks:{
    async bind(){return undefined;},onText(){},
  }});
  const stop=new AbortController();
  t.after(async()=>{stop.abort();await runtime.close();await pg.close();});
  const endpoint='/v1/runtime/devices/leases',origin='https://postgres-device.fixture';
  const send=(path:string,authorization:string,body:unknown)=>runtime.app.request(path,{method:'POST',
    headers:{authorization,'content-type':'application/json'},body:JSON.stringify(body)});
  const admin='Bearer rundo-owner-'+ownerToken;
  assert.equal((await send(endpoint,'Bearer '+ownerToken,{nodeId:'node'})).status,401);
  const issue=await send(endpoint,admin,{nodeId:'node'});
  assert.equal(issue.status,201);
  const {token,nodeId,leaseId}=await issue.json() as {token:string;nodeId:string;leaseId:string};
  const key={nodeId,leaseId};
  const task=(await new PostgresRuntimeRepository(pg).receive(owner,first,driverId)).task;
  const command={...key,taskId:task.id,requestId:randomUUID(),kind:'TASK_CANCEL'};
  assert.equal((await send(endpoint+'/commands','Bearer '+token,command)).status,401);
  assert.deepEqual(await (await send(endpoint+'/commands',admin,command)).json(),{seq:1});
  const {tunnelClient}=await import('../../../apps/cli/src/daemon/sse-post-client.ts');
  const client=tunnelClient(origin,key,token,async(input,options)=>runtime.app.fetch(new Request(input,options)));
  const stream=client.stream(0,stop.signal);
  const commands=stream[Symbol.asyncIterator]();
  try{
    const received=await commands.next();
    assert.equal(received.done,false);
    assert.equal(received.value.taskId,task.id);
    assert.equal(received.value.kind,'TASK_CANCEL');
    const events=[{seq:1,kind:'accepted',taskId:task.id}] as const;
    assert.equal((await send('/api/tunnel/events','Bearer '+token,{...key,nodeId:'other',v:1,events})).status,403);
    assert.deepEqual(await client.post(events,stop.signal),{acceptedThrough:1});
    assert.deepEqual(await client.post(events,stop.signal),{acceptedThrough:1});
    assert.equal((await send(endpoint+'/revoke',admin,key)).status,200);
    await assert.rejects(client.stream(1,stop.signal).next());
    assert.equal((await commands.next()).done,true);
  }finally{stop.abort();await commands.return?.();}
});

test('PostgreSQL stop intent checks authenticated Feishu scope before changing a running task',async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(postgresRuntimeMigration);
  const store=new PostgresRuntimeRepository(pg,()=>1000);
  const source={channel:'feishu',installation:'feishu-live-fixture',thread:'oc_fixture:om_root',messageId:'feishu-one',text:'synthetic input'} as const;
  const {task}=await store.receive(owner,source,'local-acp');
  const {task:web}=await store.receive(owner,first,'local-acp');
  const intent={installation:source.installation,thread:source.thread};
  const review=task.approval;
  await store.decideApproval(owner,task.id,{approvalId:review.id,actionDigest:review.actionDigest,decision:'approve'});
  assert.equal(await store.begin(owner,task.id),true);
  await store.attach(owner,task.id,'external-fixture');
  assert.equal(await store.flagCancel(other,task.id,intent),undefined);
  assert.equal(await store.flagCancel(owner,task.id,{...intent,installation:'feishu-live-other'}),undefined);
  assert.equal(await store.flagCancel(owner,task.id,{...intent,thread:'oc_fixture:om_other'}),undefined);
  assert.equal(await store.flagCancel(owner,web.id,intent),undefined);
  assert.equal((await store.get(owner,web.id))?.state,'queued');
  assert.equal((await store.get(owner,task.id))?.state,'running');
  for(let i=0;i<2;i++)assert.equal((await store.flagCancel(owner,task.id,intent))?.state,'cancel_requested');
  await store.finish(owner,task.id,'external-fixture',{state:'cancelled'});
  assert.equal((await store.flagCancel(owner,task.id,intent))?.state,'cancelled');
});


test('optional PostgreSQL runtime acknowledges missing execution and parks an approved task',async t=>{
  const {createPostgresRuntimeApp}=await import('../../../apps/server/src/runtime/postgres-app.ts');
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(postgresRuntimeMigration);
  const ownerToken='cf'.repeat(32);
  let attempts=0;
  const runtime=createPostgresRuntimeApp({store:pg,owner,ownerToken,driverId:'local-acp',localExecutionAvailable:()=>false,
    hooks:{async bind(){attempts++;return undefined;},onText(){}}});
  t.after(()=>runtime.close());
  const base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+ownerToken,'content-type':'application/json'};
  const request=(path:string,body?:object)=>runtime.app.request(base+path,{method:body?'POST':'GET',headers,
    body:body?JSON.stringify(body):undefined});
  const input={messageId:randomUUID(),text:'synthetic PostgreSQL parked task'};
  const receipt=await request('',input);
  assert.equal(receipt.status,201);
  const {task,executionAvailability}=await receipt.json() as {executionAvailability:string;task:{id:string;approval:{id:string;actionDigest:string}}};
  assert.equal(executionAvailability,'no_executor');
  const route='/'+task.id;
  assert.equal((await request(route+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'})).status,200);
  assert.equal(await runtime.pump(),0);
  assert.equal(attempts,0);
  assert.equal((await request('',input)).status,200);
  const current=await (await request(route)).json() as {task:{id:string;state:string;approval:{id:string;state:string}}};
  assert.equal(current.task.id,task.id);
  assert.equal(current.task.state,'queued');
  assert.equal(current.task.approval.state,'approved');
  assert.equal(current.task.approval.id,task.approval.id);
});


test('missed post-commit wake recovers from PostgreSQL and a rolled-back approval sends no hint',async t=>{
  const {createPostgresRuntimeApp}=await import('../../../apps/server/src/runtime/postgres-app.ts');
  const pg=new PGlite(),root=await realpath(await mkdtemp(join(tmpdir(),'rundo-pg-wake-recovery-')));
  await pg.exec(postgresRuntimeMigration);
  const ownerToken='de'.repeat(32),executable=await realpath(process.execPath),
    peer=fileURLToPath(new URL('../../../tests/helpers/acp-v2-session-peer.mjs',import.meta.url));
  let rollBack=false,hints=0,launches=0,launchSide:string|undefined;
  const reconciliation=Promise.withResolvers<void>(),persisted=Promise.withResolvers<void>();
  const writerStore:import('../src/runtime/postgres.ts').RuntimePostgres={
    query:pg.query.bind(pg),
    transaction:body=>pg.transaction(async tx=>{
      const result=await body(tx);
      if(rollBack)throw Error('fixture forced rollback before commit');
      return result;
    }),
  };
  const agentHooks=(side:string)=>({
    async bind(_owner:typeof owner,row:{id:string}){
      launches++;launchSide=side;
      return {agent:{executable,cwd:root,args:[peer,'ready',row.id+':start']},grant:{owner:owner.actor,workspace:'fixture',root},current:()=>true};
    },onText(){},
    async reconcileResult(_row:unknown,result:{stopReason:string}){
      await reconciliation.promise;
      if(result.stopReason==='end_turn')return {state:'succeeded' as const,summary:'fixture confirmed'};
    },
    finalReceipt(){persisted.resolve();},
  });
  // The wake subscriber may be absent; production always has an independent scan of this same ledger.
  const writer=createPostgresRuntimeApp({store:writerStore,owner,ownerToken,driverId:'local-acp',onCommittedWork(){hints++;},hooks:agentHooks('writer')});
  const reader=createPostgresRuntimeApp({store:pg,owner,ownerToken,driverId:'local-acp',hooks:agentHooks('reader')});
  t.after(async()=>{reconciliation.resolve();await writer.close();await reader.close();await pg.close();await rm(root,{recursive:true,force:true});});
  const base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+ownerToken,'content-type':'application/json'};
  const call=(path:string,body:object)=>writer.app.request(base+path,{method:'POST',headers,body:JSON.stringify(body)});
  const task=async()=>{
    const response=await call('',{messageId:randomUUID(),text:'synthetic approved text'});
    assert.equal(response.status,201);
    return (await response.json() as {task:{id:string;approval:{id:string;actionDigest:string}}}).task;
  };
  const approval=(row:Awaited<ReturnType<typeof task>>)=>call('/'+row.id+'/approval',{
    approvalId:row.approval.id,actionDigest:row.approval.actionDigest,decision:'approve',
  });
  const rolled=await task();
  rollBack=true;assert.notEqual((await approval(rolled)).status,200);rollBack=false;
  assert.equal(hints,0);
  assert.equal(await reader.pump(),0);assert.equal(launches,0);
  const committed=await task();
  assert.equal((await approval(committed)).status,200);
  assert.equal(hints,1);assert.equal(launches,0);
  assert.equal((await approval(committed)).status,200);
  assert.equal(hints,1);
  const inspect=new PostgresRuntimeRepository(pg);
  const unrelated=(await inspect.receive(other,{...first,messageId:'other-owner'},'local-acp')).task;
  await inspect.decideApproval(other,unrelated.id,{approvalId:unrelated.approval.id,actionDigest:unrelated.approval.actionDigest,decision:'approve'});
  for(let attempt=0;attempt<20;attempt++){
    // Duplicate stale wakes can call both pumps. The transaction, not the hint, chooses one claimant.
    await Promise.all([writer.pump(),reader.pump()]);
    if((await inspect.get(owner,committed.id))?.externalId)break;
    await wait(30);
  }
  const started=await inspect.get(owner,committed.id);
  assert.ok(started?.externalId);
  assert.equal(started.state,'running');
  const executor=launchSide==='writer'?writer:reader,observer=executor===writer?reader:writer;
  for(let n=0;n<4;n++)assert.equal(await observer.pump(),0);
  assert.equal(await executor.pump(),1);
  // Nobody pumps after the real stdio boundary reports terminal evidence.
  reconciliation.resolve();
  await Promise.race([persisted.promise,wait(2500,undefined,{ref:false}).then(()=>assert.fail('missing durable receipt'))]);
  await executor.close();
  const read=await observer.app.request(base+'/'+committed.id,{headers});
  assert.equal(read.status,200);
  assert.equal((await inspect.get(owner,committed.id))?.externalId,started.externalId);
  assert.equal((await read.json() as {task:{state:string}}).task.state,'succeeded');
  assert.equal((await inspect.get(owner,committed.id))?.summary,'fixture confirmed');
  assert.deepEqual(await inspect.readOutput(owner,committed.id,0),[{seq:1,messageId:'fixture-agent',text:'fixture output'}]);
  assert.equal(launches,1);
  assert.equal((await inspect.get(owner,rolled.id))?.approval.state,'pending');
  assert.equal((await inspect.get(other,unrelated.id))?.state,'queued');
});

test('local terminal receipts are immutable, scoped, and require the matching start acknowledgement',async t=>{
  const pg=new PGlite();t.after(()=>pg.close());
  await pg.exec(postgresRuntimeMigration);
  const store=new PostgresRuntimeRepository(pg),reopened=new PostgresRuntimeRepository(pg);
  const pending=async(messageId:string)=>{
    const {task}=await store.receive(owner,{...first,messageId},'local-acp');
    await store.decideApproval(owner,task.id,{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'});
    assert.equal(await store.begin(owner,task.id),true);
    return task.id;
  };
  const status={state:'succeeded',summary:'verified local result'} as const;
  const id=await pending('receipt-before-attach');
  assert.equal(await store.recordLocalFinal(other,id,'run',status),false);
  assert.equal(await store.recordLocalFinal(owner,id,'run',{state:'cancelled'}),false);
  assert.equal(await store.recordLocalFinal(owner,id,'run',status),true);
  assert.equal((await reopened.get(owner,id))?.state,'submitting');
  assert.equal(await reopened.recordLocalFinal(owner,id,'run',{state:'failed',summary:'conflicting result'}),false);
  await reopened.attach(owner,id,'run');
  assert.equal((await store.get(owner,id))?.state,'succeeded');
  assert.equal(await reopened.recordLocalFinal(owner,id,'run',status),true);
  assert.equal((await store.timeline(owner,id)).filter(item=>item.kind==='task'&&item.state==='succeeded').length,1);

  const mismatch=await pending('receipt-mismatched');
  assert.equal(await store.recordLocalFinal(owner,mismatch,'stale-run',status),true);
  await reopened.attach(owner,mismatch,'current-run');
  assert.equal((await store.get(owner,mismatch))?.state,'running');
  assert.equal((await reopened.due('local-acp',16,true,{owner,localHandles:[]})).length,0);
  assert.deepEqual((await reopened.due('local-acp',16,true,{owner,localHandles:['current-run']})).map(row=>row.id),[mismatch]);
});

test('PostgreSQL IM intake persists one scoped receipt on intake and never reclaims a reserved send',async t=>{
  const {postgresIntakeReceipts}=await import('../src/runtime/intake-receipts.ts');
  const pg=new PGlite();t.after(()=>pg.close());
  await pg.exec(postgresRuntimeMigration);
  const store=new PostgresRuntimeRepository(pg,()=>1000);
  const channel={...first,channel:'telegram',installation:'telegram-live-fixture',thread:'-200022:40:327'} as const;
  const placement={workspace:'default',mode:'direct',intakeNotice:'accepted'} as const;
  const {task}=await store.receive(owner,channel,'local-acp',900_000,placement);
  assert.equal((await store.receive(owner,channel,'local-acp',900_000,placement)).duplicate,true);
  const rejoined=postgresIntakeReceipts(pg);
  assert.equal(await rejoined.take(other,{telegram:channel.installation},1000),undefined);
  assert.equal(await rejoined.take(owner,{telegram:'wrong-installation'},1000),undefined);
  const competing=await Promise.all([rejoined,postgresIntakeReceipts(pg)].map(client=>
    client.take(owner,{telegram:channel.installation},1000)));
  assert.deepEqual(competing.filter(Boolean),[{id:task.id,tenant:owner.tenant,channel:'telegram',
    installation:channel.installation,thread:channel.thread,availability:'accepted'}]);
  await rejoined.settle(other,task.id,'sent');
  await rejoined.settle(owner,task.id,'review');
  assert.deepEqual((await pg.query('SELECT state FROM rundo_runtime_intake_receipts')).rows,[{state:'review'}]);
  assert.equal(await postgresIntakeReceipts(pg).take(owner,{telegram:channel.installation},1000),undefined);
  assert.equal((await store.get(owner,task.id))?.approval.state,'pending');
  await store.receive(owner,{...channel,messageId:'expired-receipt'},'local-acp',900_000,placement);
  assert.equal(await rejoined.take(owner,{telegram:channel.installation},301000),undefined);
});

test('PostgreSQL relay readiness is one-use, scoped and expires across replicas independently from connection activity',async()=>{
  const {PostgresTunnelStore,postgresTunnelMigration}=await import('../src/tunnel/postgres.ts');
  const pg=new PGlite();let now=1000;
  try{
    await pg.exec(postgresTunnelMigration);
    const a=new PostgresTunnelStore(pg,()=>now),b=new PostgresTunnelStore(pg,()=>now);
    const who={tenant:'fixture',actor:'owner'},outside={tenant:'fixture',actor:'other'};
    const scope={nodeId:'desktop',leaseId:'fixture-lease'},leaseToken='b8'.repeat(32);
    const job='e050ec82-3d24-4cda-a8f2-62af9d590406',ticket='a1'.repeat(16),older='91'.repeat(16);
    await a.grant(scope,leaseToken,who);
    assert.equal(await a.issueReadiness(scope,older),true);
    assert.equal(await b.issueReadiness(scope,ticket),true);
    assert.equal(await a.attestReadiness(scope,older,[job]),false);
    const contenders=await Promise.all([a.attestReadiness(scope,ticket,[job]),b.attestReadiness(scope,ticket,[job])]);
    assert.equal(contenders.filter(Boolean).length,1);
    assert.equal(await b.ownerReadiness(who,scope,job),'ready');
    assert.equal(await b.ownerReadiness(outside,scope,job),undefined);
    assert.deepEqual((await b.ownerStatus(who))[0]?.readiness,{state:'ready',count:1});
    now=16_000;
    assert.ok(await a.authenticate('Bearer '+leaseToken));
    const after=(await b.ownerStatus(who))[0];
    assert.equal(after?.observedAgeMs,0);
    assert.deepEqual(after?.readiness,{state:'stale',count:0});
    assert.equal(await a.ownerReadiness(who,scope,job),'unknown');
    now=2000;
    assert.equal(await b.ownerReadiness(who,scope,job),'unknown');
    assert.equal(await a.issueReadiness(scope,ticket),true);
    now=22_000;
    assert.equal(await b.attestReadiness(scope,ticket,[job]),false);
    assert.equal(await a.revoke(scope,who),true);
    assert.equal(await b.issueReadiness(scope,ticket),false);
  }finally{await pg.close();}
});

const handoffConfigRevision='a2'.repeat(32);
const handoffScope={tenant:owner.tenant,owner:owner.actor,threadId:'oc_fixture:om_thread',workspace:'workspace-a'};
async function pgHandoffSource(repo:PostgresRuntimeRepository):Promise<HandoffRequest>{
  const {task}=await repo.receive(owner,{...first,channel:'feishu',installation:'feishu-live-test',
    thread:handoffScope.threadId,messageId:randomUUID()},'agent-a',900_000,{workspace:handoffScope.workspace,mode:'direct'});
  const gate=task.approval;
  await repo.decideApproval(owner,task.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
  assert.equal(await repo.begin(owner,task.id),true);
  await repo.attach(owner,task.id,'attempt-a');
  return {requestId:randomUUID(),reason:'manual',source:{
    scope:handoffScope,sessionId:task.id,agentId:'agent-a',attemptId:'attempt-a',configurationRevision:handoffConfigRevision,
    revision:(await repo.handoffRevision(owner,task.id))!,access:'read',publicSummary:'approved public summary',artifacts:[],
  },target:{scope:handoffScope,agentId:'agent-b',configurationRevision:'cfg-b',access:'unrestricted'},nextInstruction:'new instruction'};
}
async function pgHandoffExit(repo:PostgresRuntimeRepository,input:HandoffRequest){
  const {sessionId,attemptId}=input.source;
  assert.equal(await repo.recordLocalFinal(owner,sessionId,attemptId,{state:'succeeded',summary:'terminal'}),true);
  const saved={owner:owner.actor,workspace:handoffScope.workspace,runId:sessionId,externalId:attemptId,sessionId:'acp-proof-session',
    receiptId:randomUUID(),processGroupGone:true as const,backgroundClear:true as const,sourceConfigurationRevision:handoffConfigRevision};
  assert.equal(await repo.recordAcpRetirement(other,saved),false);
  assert.equal(await repo.recordAcpRetirement(owner,{...saved,externalId:'wrong-attempt'}),false);
  assert.equal(await repo.recordAcpRetirement(owner,saved),true);
  assert.equal(await repo.recordAcpRetirement(owner,{...saved,receiptId:randomUUID()}),false);
  assert.equal(await repo.recordAcpRetirement(owner,{...saved,sourceConfigurationRevision:'b2'.repeat(32)}),false);
  assert.equal(await repo.acpRetirement(other,sessionId),undefined);
  return (await repo.acpRetirement(owner,sessionId))!;
}
const allowPgHandoff=(plan:HandoffPlan):HandoffAdmission=>({
  reviewedDigest:plan.digest, // Fixture for a trusted approval lookup.
  source:{scope:handoffScope,sessionId:plan.fromSessionId,attemptId:'attempt-a',agentId:'agent-a',driverId:'agent-a',
    configurationRevision:handoffConfigRevision,access:'read'},
  target:{scope:handoffScope,agentId:'agent-b',driverId:'agent-b',configurationRevision:'cfg-b',
    maximumAccess:'unrestricted',enforcedAccess:'read'},
});

test('PostgreSQL handoff commits one pending successor and replays after the store is reopened',async()=>{
  const root=await mkdtemp(join(tmpdir(),'rundo-pg-handoff-'));
  let pg=new PGlite(root);
  try{
    await pg.exec(postgresRuntimeMigration);await pg.exec(postgresRuntimeMigration);
    const {PostgresRuntimeArtifacts,postgresArtifactsMigration}=await import('../src/runtime/postgres-artifacts.ts');
    await pg.exec(postgresArtifactsMigration);
    let repo=new PostgresRuntimeRepository(pg);
    const input=await pgHandoffSource(repo),storage=new PostgresRuntimeArtifacts(pg);
    const artifact=(await storage.save(owner,input.source.sessionId,{name:'review.txt',text:'artifact body'}))!;
    const request={...input,source:{...input.source,artifacts:[{id:artifact.id,sha256:artifact.sha256}]}};
    let retires=0;
    const authority={admission:allowPgHandoff,retire:async()=>{++retires;return pgHandoffExit(repo,request);}};
    const result=await handoffSession(request,repo.handoffPort(owner,authority));
    assert.equal(result.state,'queued');if(result.state!=='queued')throw Error('missing successor');
    const id=result.receipt.successorId;
    const next=(await repo.get(owner,id))!;
    assert.equal(next.state,'queued');assert.equal(next.driverId,'agent-b');assert.equal(next.text,request.nextInstruction);
    assert.equal(next.channel,'feishu');assert.equal(next.installation,'feishu-live-test');assert.equal(next.thread,handoffScope.threadId);
    assert.deepEqual((await pg.query('SELECT workspace FROM rundo_runtime_task_workspaces WHERE task_id=$1',[id])).rows,
      [{workspace:handoffScope.workspace}]);
    const context=(await pg.query<{context_json:string}>('SELECT context_json FROM rundo_runtime_handoffs WHERE successor_id=$1',[id])).rows[0];
    assert.deepEqual(JSON.parse(context!.context_json),{sourceAgentId:'agent-a',targetAgentId:'agent-b',
      targetConfigurationRevision:'cfg-b',effectiveAccess:'read',reason:'manual',priorSummary:'approved public summary',artifacts:[{id:artifact.id,sha256:artifact.sha256}]});
    assert.equal((await repo.timeline(owner,input.source.sessionId)).filter(item=>item.kind==='handoff').length,1);
    const gate=next.approval;assert.equal(gate.state,'pending');
    assert.equal(await repo.handoffLaunchPin(owner,id),undefined);
    await repo.decideApproval(owner,id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    const pin=await repo.handoffLaunchPin(owner,id);
    assert.equal(pin?.actionDigest,gate.actionDigest);
    assert.equal(pin?.targetConfigurationRevision,'cfg-b');
    assert.equal(pin?.effectiveAccess,'read');
    assert.equal(await repo.handoffLaunchPin(other,id),undefined);
    await pg.query('UPDATE rundo_runtime_approvals SET expires_at=expires_at+1000 WHERE id=$1',[gate.id]);
    assert.equal(await repo.handoffLaunchPin(owner,id),undefined);
    await pg.query('UPDATE rundo_runtime_approvals SET expires_at=$1 WHERE id=$2',[gate.expiresAt,gate.id]);
    assert.equal(await repo.begin(owner,id),false);
    assert.equal((await repo.due('agent-b')).some(task=>task.id===id),false);
    await pg.close();pg=new PGlite(root);
    repo=new PostgresRuntimeRepository(pg);
    assert.deepEqual(await handoffSession(request,repo.handoffPort(owner,authority)),
      {state:'queued',receipt:result.receipt,replayed:true});
    assert.deepEqual(await handoffSession({...request,requestId:randomUUID()},repo.handoffPort(owner,authority)),
      {state:'blocked',reason:'source-not-reserved'});
    assert.equal(retires,1);assert.equal(await repo.get(other,id),undefined);
    const observation=()=>({scope:handoffScope,taskId:id,idempotencyKey:id+':start',planDigest:result.receipt.digest,
      driverId:'agent-b',agentId:'agent-b',configurationRevision:'cfg-b',enforcedAccess:'read' as const,
      approvalId:gate.id,actionDigest:gate.actionDigest,instructionDigest:pin!.instructionDigest});
    let observed=0;
    assert.equal(await repo.beginHandoff(owner,id,()=>++observed===1?observation():undefined),undefined);
    assert.equal((await repo.get(owner,id))?.state,'queued');
    assert.equal((await pg.query('SELECT 1 FROM rundo_runtime_handoff_launch_claims')).rows.length,0);
    const claims=await Promise.all([repo.beginHandoff(owner,id,observation),repo.beginHandoff(owner,id,observation)]);
    const valid=claims.filter(claim=>typeof claim==='string');
    assert.equal(valid.length,1);
    assert.equal(await repo.authorizeHandoffLaunch(other,id,valid[0]!,observation),false);
    assert.equal(await repo.claimRecoveryProbe(owner,id),false);
    assert.equal((await repo.due('agent-b')).some(task=>task.id===id),false);
    assert.equal(await repo.attachHandoff(owner,id,valid[0]!,'early-handle'),false);
    observed=0;
    assert.equal(await repo.authorizeHandoffLaunch(owner,id,valid[0]!,
      ()=>++observed===1?observation():undefined),false);
    assert.equal((await pg.query<{admitted:number}>('SELECT admitted FROM rundo_runtime_handoff_launch_claims')).rows[0]?.admitted,0);
    // Cancellation before launch authorization can be confirmed without speaking to an Agent.
    await repo.flagCancel(owner,id);
    assert.equal((await repo.get(owner,id))?.state,'cancelled');
    assert.equal(await repo.authorizeHandoffLaunch(owner,id,valid[0]!,observation),false);
  }finally{await pg.close();await rm(root,{recursive:true,force:true});}
});

test('PostgreSQL handoff denies legacy and stale workspace claims and rolls back incomplete queue writes',async t=>{
  const pg=new PGlite();t.after(()=>pg.close());await pg.exec(postgresRuntimeMigration);
  const repo=new PostgresRuntimeRepository(pg),input=await pgHandoffSource(repo);
  const plan=await prepareSessionHandoff(input);
  const port=repo.handoffPort(owner,{admission:allowPgHandoff,retire:async()=>pgHandoffExit(repo,input)});
  assert.deepEqual(await port.reserve({...plan,targetConfigurationRevision:'tampered'}),{kind:'blocked'});
  assert.deepEqual(await repo.handoffPort(other,{admission:allowPgHandoff,retire:async()=>undefined}).reserve(plan),{kind:'blocked'});
  const foreignScope={...handoffScope,workspace:'other-workspace'};
  const foreign=await prepareSessionHandoff({...input,source:{...input.source,scope:foreignScope},
    target:{...input.target,scope:foreignScope}});
  assert.deepEqual(await port.reserve(foreign),{kind:'blocked'});
  await pg.query('DELETE FROM rundo_runtime_task_workspaces WHERE task_id=$1',[input.source.sessionId]);
  assert.deepEqual(await port.reserve(plan),{kind:'blocked'});
  await pg.query('INSERT INTO rundo_runtime_task_workspaces VALUES($1,$2)',[input.source.sessionId,handoffScope.workspace]);
  await pg.exec(`CREATE FUNCTION fixture_deny_handoff() RETURNS trigger LANGUAGE plpgsql AS $test$
    BEGIN IF NEW.kind='handoff' THEN RAISE EXCEPTION 'fixture write failure'; END IF;RETURN NEW; END $test$;
    CREATE TRIGGER fixture_handoff_marker BEFORE INSERT ON rundo_runtime_timeline
    FOR EACH ROW EXECUTE FUNCTION fixture_deny_handoff();`);
  assert.deepEqual(await handoffSession(input,port),{state:'blocked',reason:'enqueue-unconfirmed'});
  assert.deepEqual((await pg.query('SELECT successor_id FROM rundo_runtime_handoffs')).rows,[{successor_id:null}]);
  assert.deepEqual((await pg.query('SELECT COUNT(*)::int AS total FROM rundo_runtime_tasks')).rows,[{total:1}]);
  assert.deepEqual((await pg.query('SELECT COUNT(*)::int AS total FROM rundo_runtime_approvals')).rows,[{total:1}]);
  assert.deepEqual(await port.reserve(plan),{kind:'blocked'});
});

test('PostgreSQL rechecks target enforcement after asynchronous writes and rolls back on revocation',async t=>{
  const pg=new PGlite();t.after(()=>pg.close());await pg.exec(postgresRuntimeMigration);
  const repo=new PostgresRuntimeRepository(pg),input=await pgHandoffSource(repo),plan=await prepareSessionHandoff(input);
  const facts=allowPgHandoff(plan);
  const wide=repo.handoffPort(owner,{admission:()=>({...facts,target:{...facts.target,enforcedAccess:'unrestricted'}}),
    retire:async()=>undefined});
  assert.deepEqual(await wide.reserve(plan),{kind:'blocked'});
  let checks=0;
  const port=repo.handoffPort(owner,{admission:()=>++checks===2?undefined:facts,retire:async()=>undefined});
  const reserve=await repo.handoffPort(owner,{admission:()=>facts,retire:async()=>undefined}).reserve(plan);
  if(reserve.kind!=='acquired')throw Error('missing reserve');
  const proof=await pgHandoffExit(repo,input);
  await assert.rejects(port.enqueue(plan,reserve.fence,proof));
  assert.equal(checks,2);
  assert.deepEqual((await pg.query('SELECT successor_id FROM rundo_runtime_handoffs')).rows,[{successor_id:null}]);
  assert.deepEqual((await pg.query('SELECT COUNT(*)::int AS total FROM rundo_runtime_tasks')).rows,[{total:1}]);
  assert.equal((await repo.timeline(owner,input.source.sessionId)).some(item=>item.kind==='handoff'),false);
});

test('PostgreSQL handoff refuses a source receipt pinned to a different enrollment',async t=>{
  const pg=new PGlite();t.after(()=>pg.close());await pg.exec(postgresRuntimeMigration);
  const repo=new PostgresRuntimeRepository(pg),input=await pgHandoffSource(repo),id=input.source.sessionId;
  assert.equal(await repo.recordLocalFinal(owner,id,'attempt-a',{state:'succeeded',summary:'finished'}),true);
  assert.equal(await repo.recordAcpRetirement(owner,{owner:owner.actor,workspace:handoffScope.workspace,runId:id,
    externalId:'attempt-a',sessionId:'other-enrollment',receiptId:randomUUID(),processGroupGone:true,backgroundClear:true,
    sourceConfigurationRevision:'b2'.repeat(32)}),true);
  const plan=await prepareSessionHandoff({...input,source:{...input.source,revision:(await repo.handoffRevision(owner,id))!}});
  const port=repo.handoffPort(owner,{admission:allowPgHandoff,retire:async()=>undefined});
  assert.equal(await port.authorize(plan),true);
  assert.deepEqual(await port.reserve(plan),{kind:'blocked'});
  assert.deepEqual((await pg.query('SELECT COUNT(*)::int AS total FROM rundo_runtime_handoffs')).rows,[{total:0}]);
});

test('PostgreSQL opt-in handoff runner launches the pinned ACP target, preserving its original task thread',async t=>{
  if(!['linux','darwin'].includes(process.platform))return t.skip('Native process-group proof unavailable');
  const {createPostgresRuntimeApp}=await import('../../../apps/server/src/runtime/postgres-app.ts');
  const {readFile}=await import('node:fs/promises');
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-pg-handoff-exec-'))),db=new PGlite();
  const closes:Array<()=>Promise<void>>=[];
  t.after(async()=>{try{await Promise.all(closes.map(close=>close()));}finally{await db.close();await rm(root,{recursive:true,force:true});}});
  await db.exec(postgresRuntimeMigration);
  const store=new PostgresRuntimeRepository(db),scope={...handoffScope,threadId:'direct'};
  const {task}=await store.receive(owner,{...first,thread:scope.threadId},'agent-a',900_000,{workspace:scope.workspace,mode:'direct'});
  await store.decideApproval(owner,task.id,{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'});
  assert.equal(await store.begin(owner,task.id),true);
  await store.attach(owner,task.id,'attempt-a');
  const targetRevision='b2'.repeat(32);
  const request:HandoffRequest={requestId:randomUUID(),reason:'manual',source:{scope,sessionId:task.id,
    agentId:'agent-a',attemptId:'attempt-a',revision:(await store.handoffRevision(owner,task.id))!,configurationRevision:handoffConfigRevision,
    access:'read',publicSummary:'confirmed PostgreSQL context',artifacts:[]},
  target:{scope,agentId:'agent-b',configurationRevision:targetRevision,access:'read'},nextInstruction:'synthetic approved text'};
  const result=await handoffSession(request,store.handoffPort(owner,{
    admission:plan=>{
      const facts=allowPgHandoff(plan);
      return {...facts,source:{...facts.source,scope},target:{...facts.target,scope,configurationRevision:targetRevision}};
    },
    retire:async()=>{
      assert.equal(await store.recordLocalFinal(owner,task.id,'attempt-a',{state:'succeeded',summary:'source finished'}),true);
      assert.equal(await store.recordAcpRetirement(owner,{owner:owner.actor,workspace:scope.workspace,runId:task.id,
        externalId:'attempt-a',sessionId:'old-wire-session',receiptId:randomUUID(),processGroupGone:true,backgroundClear:true,
        sourceConfigurationRevision:handoffConfigRevision}),true);
      return store.acpRetirement(owner,task.id);
    },
  }));
  if(result.state!=='queued')throw Error('Fixture missing queued handoff');
  const id=result.receipt.successorId,gate=(await store.get(owner,id))!.approval;
  const activity=(driver?:string)=>postgresActivityPage(db,owner,'agent-a',scope.workspace,'attention',[],undefined,true,driver);
  assert.deepEqual((await activity()).items,[]);
  assert.deepEqual((await activity('other')).items,[]);
  assert.deepEqual((await activity('agent-b')).items.map(i=>[i.id,i.handoff,i.title]),[[id,true,undefined]]);
  const log=join(root,'calls.jsonl');
  const target={driverId:'agent-b',agentId:'agent-b',revision:targetRevision,enforcedAccess:'read' as const,
    grant:{owner:owner.actor,workspace:scope.workspace,root},current:()=>true,
    agent:{executable:await realpath(process.execPath),cwd:root,args:[fileURLToPath(new URL(
      '../../../tests/helpers/acp-v2-session-peer.mjs',import.meta.url)),'handoff-proof',id+':start',log]}};
  const app=createPostgresRuntimeApp({store:db,owner,ownerToken:'ab'.repeat(32),driverId:'agent-a',
    hooks:{async bind(){return undefined;},onText(){}},handoffTarget:{driverId:'agent-b',dispatchApproved:true,lookupTarget:()=>target}});
  closes.push(app.close);
  assert.equal(await app.startHandoff(id),'not-started');
  const base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+'ab'.repeat(32),'content-type':'application/json'};
  const {task:shown}=await (await app.app.request(base+'/'+id,{headers})).json();
  assert.equal(shown.handoffReview.summary,request.source.publicSummary);
  const response=await app.app.request(base+'/'+id+'/approval',{method:'POST',headers,
    body:JSON.stringify({approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'})});
  assert.equal(response.status,200);
  await app.pump();
  assert.ok((await store.get(owner,id))?.externalId);
  const end=AbortSignal.timeout(5000);
  let summary;
  while(!summary){
    await app.pump();
    summary=await store.acpRetirement(owner,id);
    if(!summary)await wait(30,undefined,{signal:end});
  }
  assert.equal(summary.sourceConfigurationRevision,targetRevision);
  assert.equal((await store.get(owner,id))?.thread,scope.threadId);
  assert.equal((await store.get(owner,id))?.state,'succeeded');
  assert.equal((await store.readOutput(owner,id,0))[0]?.text,'fixture output');
  const calls=(await readFile(log,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(calls.map(row=>row.event),['spawn','prompt']);
  assert.equal(calls[1].prompt[0].text,request.nextInstruction);
  assert.equal(JSON.parse(calls[1].prompt[1].text.split('\n')[1]).summary,request.source.publicSummary);
  assert.equal(await app.startHandoff(id),'not-started');
});

test('PostgreSQL production workbench queues one manual preview only for the attested retired source',async t=>{
  const {createPostgresRuntimeApp}=await import('../../../apps/server/src/runtime/postgres-app.ts');
  const pg=new PGlite();const closes:Array<()=>Promise<void>>=[];
  t.after(async()=>{try{await Promise.all(closes.map(close=>close()));}finally{await pg.close();}});
  await pg.exec(postgresRuntimeMigration);
  let now=Date.now();
  const clock=()=>now;
  const ledger=new PostgresRuntimeRepository(pg,clock),scope={...handoffScope,threadId:'direct'};
  const row=(await ledger.receive(owner,first,'agent-a',900_000,{workspace:scope.workspace,mode:'direct'})).task;
  await ledger.decideApproval(owner,row.id,{approvalId:row.approval.id,actionDigest:row.approval.actionDigest,decision:'approve'});
  assert.equal(await ledger.begin(owner,row.id),true);
  await ledger.attach(owner,row.id,'manual-source');
  const target={driverId:'agent-b',agentId:'alternate',revision:'b2'.repeat(32),enforcedAccess:'read' as const,
    agent:{executable:'/fixture/never-started',cwd:'/fixture/workspace',args:[]},current:()=>true,
    grant:{owner:owner.actor,workspace:scope.workspace,root:'/fixture/workspace'}};
  const app=createPostgresRuntimeApp({store:pg,owner,clock,ownerToken:'ab'.repeat(32),driverId:'agent-a',hooks:{async bind(){return undefined;},onText(){}},
    handoffTarget:{driverId:'agent-b',lookupTarget:()=>target,manual:{targets:[{id:'alternate',label:'Alternate'}],
      source:(_scope,revision)=>revision===handoffConfigRevision?{agentId:'agent-a',access:'read'}:undefined}}});
  closes.push(app.close);
  const base='/v1/runtime/tasks/'+row.id,headers={authorization:'Bearer rundo-owner-'+'ab'.repeat(32),'content-type':'application/json'};
  const post=(suffix:string,data:object)=>app.app.request(base+'/handoff/'+suffix,{method:'POST',headers,body:JSON.stringify(data)});
  const input={targetAgentId:'alternate',nextInstruction:'follow the original task'};
  assert.equal((await post('preview',input)).status,409);
  assert.equal(await ledger.recordLocalFinal(owner,row.id,'manual-source',{state:'succeeded',summary:'old result'}),true);
  assert.equal(await ledger.recordAcpRetirement(owner,{owner:owner.actor,workspace:scope.workspace,runId:row.id,
    externalId:'manual-source',sessionId:'old-wire-session',receiptId:randomUUID(),processGroupGone:true,backgroundClear:true,
    sourceConfigurationRevision:handoffConfigRevision}),true);
  assert.deepEqual(await (await app.app.request(base+'/handoff-options',{headers})).json(),
    {targets:[{id:'alternate',label:'Alternate'}],artifacts:[]});
  const {review}=await (await post('preview',input)).json();
  assert.equal(review.summary,'old result');assert.equal(review.access,'read');
  const select={id:review.id,digest:review.digest};
  const result=await post('submit',select);assert.equal(result.status,201);
  const {taskId}=await result.json();
  assert.equal((await ledger.get(owner,taskId))?.approval.state,'pending');
  assert.equal((await ledger.get(owner,taskId))?.externalId,null);
  assert.deepEqual(await (await post('submit',select)).json(),{taskId});
  assert.equal((await post('preview',input)).status,409);
  now=(await ledger.get(owner,taskId))!.approval.expiresAt;
  await app.pump();
  assert.equal((await ledger.get(owner,taskId))?.state,'cancelled');
  assert.equal((await ledger.get(owner,taskId))?.approval.state,'expired');
});

test('PostgreSQL stop for handoff is fenced by the attached native attempt and still requires retirement',async t=>{
  if(!['linux','darwin'].includes(process.platform))return t.skip('native process groups required');
  const {createPostgresRuntimeApp}=await import('../../../apps/server/src/runtime/postgres-app.ts');
  const pg=new PGlite();
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-pg-live-handoff-')));
  const closes:Array<()=>Promise<void>>=[];
  t.after(async()=>{try{await Promise.all(closes.map(close=>close()));}finally{await pg.close();await rm(root,{recursive:true,force:true});}});
  await pg.exec(postgresRuntimeMigration);
  const ledger=new PostgresRuntimeRepository(pg),workspace=handoffScope.workspace,driverId='agent-a';
  const peer=fileURLToPath(new URL('../../../tests/helpers/acp-v2-session-peer.mjs',import.meta.url));
  const executable=await realpath(process.execPath),grant={owner:owner.actor,workspace,root};
  const source={executable,cwd:root,args:[peer,'handoff-cancel','durable-fixture',join(root,'old.log')]};
  const target={driverId:'agent-b',agentId:'alternate',revision:'b2'.repeat(32),enforcedAccess:'unrestricted' as const,
    agent:{executable,cwd:root,args:[peer,'handoff-proof','durable-fixture',join(root,'next.log')]},current:()=>true,grant};
  const app=createPostgresRuntimeApp({store:pg,owner,ownerToken:'ab'.repeat(32),driverId,
    handoffSource:{workspace,configurationRevision:handoffConfigRevision},handoffTarget:{driverId:'agent-b',
      lookupTarget:()=>target,manual:{targets:[{id:'alternate',label:'Alternate'}],
        source:(scope,revision)=>scope.workspace===workspace&&revision===handoffConfigRevision?{agentId:driverId,access:'unrestricted'}:undefined}},
    hooks:{async bind(){return {agent:source,grant,current:()=>true};},onText(){},
      async reconcileResult(_request,result){return result.stopReason==='cancelled'?{state:'cancelled'}:undefined;}}});
  closes.push(app.close);
  const row=(await ledger.receive(owner,{...first,text:'synthetic approved text'},driverId,90_000,{workspace,mode:'direct'})).task;
  const base='/v1/runtime/tasks/'+row.id,headers={authorization:'Bearer rundo-owner-'+'ab'.repeat(32),'content-type':'application/json'};
  const post=(step:string,body:object)=>app.app.request(base+'/handoff/'+step,{method:'POST',headers,body:JSON.stringify(body)});
  assert.equal((await post('stop',{})).status,409);
  await ledger.decideApproval(owner,row.id,{approvalId:row.approval.id,actionDigest:row.approval.actionDigest,decision:'approve'});
  await app.pump();
  const id=(await ledger.get(owner,row.id))?.externalId;
  assert.ok(id);
  const expected={driverId,workspace,externalId:id};
  assert.equal(await ledger.flagCancel(other,row.id,undefined,expected),undefined);
  assert.equal(await ledger.flagCancel(owner,row.id,undefined,{...expected,externalId:'other-attempt'}),undefined);
  assert.equal(await ledger.flagCancel(owner,row.id,undefined,{...expected,workspace:'other-workspace'}),undefined);
  assert.equal((await ledger.get(owner,row.id))?.state,'running');
  const {task}=await (await app.app.request(base,{headers})).json();
  assert.equal(task.handoffPhase,'stop-required');
  const input={targetAgentId:'alternate',nextInstruction:'continue after proven exit'};
  assert.equal((await post('preview',input)).status,409);
  assert.equal((await post('stop',{})).status,202);
  assert.equal((await post('stop',{})).status,409);
  const deadline=AbortSignal.timeout(7000);
  while(!await ledger.acpRetirement(owner,row.id)){await wait(30,undefined,{signal:deadline});await app.pump();}
  const {review}=await (await post('preview',input)).json();
  assert.equal(review.summary,'fixture output');
  const submitted=await post('submit',{id:review.id,digest:review.digest});
  assert.equal(submitted.status,201);
  const {taskId}=await submitted.json();
  assert.equal((await ledger.get(owner,taskId))?.approval.state,'pending');
  assert.equal((await ledger.get(owner,taskId))?.thread,first.thread);
  assert.equal(await app.startHandoff(taskId),'not-started');
});

test('PostgreSQL restores rate-limit cooldown and one review from sealed, scoped ACP retirement evidence',async t=>{
  const {createPostgresRuntimeApp}=await import('../../../apps/server/src/runtime/postgres-app.ts');
  const pg=new PGlite();const closes:Array<()=>Promise<void>>=[];
  t.after(async()=>{try{await Promise.all(closes.map(close=>close()));}finally{await pg.close();}});
  await pg.exec(postgresRuntimeMigration);
  let now=1_000_000;
  const clock=()=>now,ledger=new PostgresRuntimeRepository(pg,clock);
  const workspace=handoffScope.workspace,driverId='agent-a',revision=handoffConfigRevision;
  const row=(await ledger.receive(owner,first,driverId,90_000,{workspace,mode:'direct'})).task;
  await ledger.decideApproval(owner,row.id,{approvalId:row.approval.id,actionDigest:row.approval.actionDigest,decision:'approve'});
  assert.equal(await ledger.begin(owner,row.id),true);
  await ledger.attach(owner,row.id,'rate-limited-source');
  const proof={owner:owner.actor,workspace,runId:row.id,externalId:'rate-limited-source',sessionId:'source-wire',
    receiptId:randomUUID(),processGroupGone:true,backgroundClear:true,sourceConfigurationRevision:revision,issue:'rate-limited'} as const;
  assert.equal(await ledger.recordAcpRetirement(owner,proof),false);
  assert.equal(await ledger.recordLocalFinal(owner,row.id,proof.externalId,{state:'failed',summary:'confirmed failure'}),true);
  assert.equal(await ledger.recordAcpRetirement(owner,proof),true);
  assert.equal(await ledger.recordAcpRetirement(owner,proof),true); // Duplicate must not restart the clock.
  assert.deepEqual(await ledger.recentAcpRateLimits(other,driverId,revision,now-60_000,false),[]);
  assert.deepEqual(await ledger.recentAcpRateLimits(owner,driverId,'1'.repeat(64),now-60_000,true),[]);
  assert.deepEqual(await ledger.recentAcpRateLimits(owner,driverId,revision,now-60_000,true),[row.id]);
  const target={driverId:'agent-b',agentId:'alternate',revision:'b2'.repeat(32),enforcedAccess:'read' as const,
    agent:{executable:'/fixture/never-started',cwd:'/fixture/workspace',args:[]},current:()=>true,
    grant:{owner:owner.actor,workspace,root:'/fixture/workspace'}};
  const make=()=>createPostgresRuntimeApp({store:pg,owner,clock,ownerToken:'ab'.repeat(32),driverId,
    handoffSource:{workspace,configurationRevision:revision},hooks:{async bind(){return undefined;},onText(){}},
    handoffTarget:{driverId:'agent-b',lookupTarget:()=>target,manual:{rateLimitTarget:'alternate',
      targets:[{id:'alternate',label:'Alternate'}],source:(scope,version)=>scope.workspace===workspace&&version===revision?
        {agentId:driverId,access:'read'}:undefined}}});
  const a=make();closes.push(a.close);
  now+=1_000;
  await a.pump();
  const review=await ledger.handoffLink(owner,row.id,target.driverId,'next');
  assert.ok(review);
  const pending=await ledger.get(owner,review.id);
  assert.equal(pending?.approval.state,'pending');
  assert.equal(pending?.externalId,null);
  assert.equal(pending?.thread,first.thread);
  assert.equal((await ledger.handoffReview(owner,review.id))?.automaticProviderReview,true);
  assert.equal(await a.startHandoff(review.id),'not-started');
  await a.close();
  const restarted=make();closes.push(restarted.close);
  now+=59_000;
  assert.deepEqual(await ledger.recentAcpRateLimits(owner,driverId,revision,now-60_000,false),[]);
  await restarted.pump();
  assert.deepEqual(await ledger.handoffLink(owner,row.id,target.driverId,'next'),review);
  assert.deepEqual(await ledger.recentAcpRateLimits(owner,driverId,revision,now-900_000,true),[]);
});

test('PostgreSQL pins Feishu follow-up reviews to original owner, thread, driver and registration across successful settlement',async t=>{
  const {pgFeishuFollowupReviews}=await import('../src/runtime/feishu-followup-reviews.ts');
  const pg=new PGlite();t.after(()=>pg.close());await pg.exec(postgresRuntimeMigration);
  const store=new PostgresRuntimeRepository(pg),scope={registration:'f'.repeat(64),installation:'feishu-live-test',chat:'oc_room',driverId:'local-acp'};
  const thread=scope.chat+':om_root',reviews=pgFeishuFollowupReviews(pg,scope),session={workspace:'default',mode:'direct',feishuRegistration:scope.registration} as const;
  const original={channel:'feishu',installation:scope.installation,thread,messageId:'event_1',text:'initial request'} as const;
  const {task}=await store.receive(owner,original,scope.driverId,900000,session);
  const {task:unrelated}=await store.receive(owner,{...original,thread:scope.chat+':om_other',messageId:'event_2'},scope.driverId,900000,session);
  const add=(who:typeof owner,tid:string,root:string,eid:string,mid:string,body:string)=>reviews.offer(who,tid,root,eid,mid,body);
  await add(other,task.id,thread,'e0','m0','not owner');
  await add(owner,unrelated.id,thread,'e1','m1','wrong thread');
  await add(owner,task.id,thread,'e2','m2','before result');
  await add(owner,unrelated.id,unrelated.thread,'e3','m2','message replay in different thread');
  await add(owner,unrelated.id,unrelated.thread,'e2','m3','event replay in different thread');
  const before=await reviews.pending(owner);assert.deepEqual(before,[{id:before[0].id,taskId:task.id,text:'before result'}]);
  const {id:approvalId,actionDigest}=task.approval;
  await store.decideApproval(owner,task.id,{approvalId,actionDigest,decision:'approve'});
  assert.equal(await store.begin(owner,task.id),true);await store.attach(owner,task.id,'actual-run');
  await store.finish(owner,task.id,'actual-run',{state:'succeeded',summary:'original result'});
  await add(owner,task.id,thread,'e4','m4','after result');
  assert.deepEqual((await reviews.pending(owner)).map(r=>r.text),['after result','before result']);
  assert.equal((await store.get(owner,task.id))?.state,'succeeded');
  assert.equal((await store.get(owner,unrelated.id))?.approval?.state,'pending');
  assert.deepEqual(await reviews.pending(other),[]);
  for(const alt of [{...scope,installation:'feishu-live-alternate'},{...scope,registration:'c'.repeat(64)},
    {...scope,driverId:'other-driver'},{...scope,chat:'oc_room_2'}]){
    const rebound=pgFeishuFollowupReviews(pg,alt);
    assert.deepEqual(await rebound.pending(owner),[]);assert.equal(await rebound.dismiss(owner,task.id,before[0].id),false);
  }
  assert.equal(await reviews.dismiss(owner,unrelated.id,before[0].id),false);
  assert.equal(await reviews.dismiss(owner,task.id,before[0].id),true);
  await add(owner,task.id,thread,'e5','m2','same message after dismissal');
  assert.deepEqual((await reviews.pending(owner)).map(r=>r.text),['after result']);
  assert.equal((await pg.query<{body:string|null}>('SELECT body FROM rundo_runtime_feishu_reviews WHERE id=$1',[before[0].id])).rows[0].body,null);
});
