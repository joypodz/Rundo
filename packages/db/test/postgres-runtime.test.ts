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
  await store.flagCancel(owner,task.id);
  await store.attach(owner,task.id,'attached-one');
  const restarted=new PostgresRuntimeRepository(pg,()=>clock);
  assert.deepEqual(await restarted.readOutput(owner,task.id,0),[{seq:1,messageId:'m1',text:'synthetic chunk'}]);
  assert.deepEqual(await restarted.readOutput(other,task.id,0),[]);
  assert.equal((await restarted.due('local-acp')).length,1);
  assert.equal((await restarted.get(owner,task.id))?.state,'cancel_requested');
  await restarted.finish(owner,task.id,'untrusted',{state:'succeeded',summary:'incorrect'});
  assert.equal((await restarted.get(owner,task.id))?.state,'cancel_requested');
  await restarted.finish(owner,task.id,'attached-one',{state:'cancelled'});
  assert.equal((await restarted.get(owner,task.id))?.state,'cancelled');
  assert.deepEqual((await pg.query<{tablename:string}>("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows
    .map(row=>row.tablename).sort(),['rundo_runtime_approvals','rundo_runtime_clock','rundo_runtime_output','rundo_runtime_tasks']);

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
  assert.deepEqual(await (await request(route+'/output')).json(),{
    chunks:[{seq:1,messageId:'fixture-agent',text:'fixture output'}],nextAfter:1,
  });
});
