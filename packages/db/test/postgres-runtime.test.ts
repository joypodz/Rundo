import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {PostgresRuntimeRepository,postgresRuntimeMigration} from '../src/postgres-runtime.ts';

const owner={tenant:'fixture',actor:'owner'},other={tenant:'fixture',actor:'other'};
const first={channel:'web',installation:'runtime',thread:'direct',messageId:'one',text:'synthetic local input'} as const;

test('PostgreSQL production storage claims once and persists scoped confirmation without preview tables',async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(postgresRuntimeMigration);
  await pg.exec(postgresRuntimeMigration);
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
  assert.equal((await store.timeline(owner,task.id)).some(item=>item.kind==='output'),false);
  await store.flagCancel(owner,task.id);
  await store.attach(owner,task.id,'attached-one');
  const restarted=new PostgresRuntimeRepository(pg,()=>clock);
  assert.deepEqual(await restarted.readOutput(owner,task.id,0),[{seq:1,messageId:'m1',text:'synthetic chunk'}]);
  assert.deepEqual(await restarted.readOutput(other,task.id,0),[]);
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
    .map(row=>row.tablename).sort(),['rundo_runtime_approvals','rundo_runtime_clock','rundo_runtime_output',
      'rundo_runtime_preferences','rundo_runtime_tasks','rundo_runtime_timeline']);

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
  const {mkdtemp,realpath,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {fileURLToPath}=await import('node:url');
  const {createPostgresRuntimeApp}=await import('../../../apps/server/src/runtime-postgres-app.ts');
  const {listenRuntimeLoopback}=await import('../../../apps/server/src/runtime-loopback.ts');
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
  const timeline=await (await request(route+'/timeline')).json() as {items:{state:string}[]};
  assert.equal(timeline.items.at(-1)?.state,'succeeded');
  assert.ok(timeline.items.some(item=>item.state==='attached'));
  const tree=await (await request(route+'/tree')).json() as {nodes:{id:string;elapsedMs:number|null}[]};
  assert.equal(tree.nodes[0]?.id,task.id);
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
