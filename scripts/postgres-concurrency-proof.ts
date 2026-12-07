import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
import {PostgresExecutionRepository} from '../packages/db/src/postgres-execution.ts';
import {postgresIntakeMigration,PostgresIntake} from '../packages/db/src/postgres-intake.ts';
import {PostgresOutbox,type Queryable} from '../packages/db/src/postgres-outbox.ts';

const dir=process.argv[2],port=Number(process.env.RUNDO_PG_PROOF_PORT),password=process.env.RUNDO_PG_PROOF_PASSWORD;
if(!dir||!Number.isSafeInteger(port)||port<=1024||port>65535||!password)
  throw Error('请准备仅监听回环的独立 PostgreSQL 测试实例，并填写运行参数');
type PgClient=Queryable&{connect():Promise<void>;end():Promise<void>};
const {Client}=createRequire(resolve(dir,'package.json'))('pg') as {Client:new(options:object)=>PgClient};
const settings={host:'127.0.0.1',port,database:'postgres',user:'rundo_proof',password,
  application_name:'rundo-isolated-proof',connectionTimeoutMillis:3000,statement_timeout:3000};
const [first,second]=[new Client(settings),new Client(settings)];
const schema='rundo_proof_'+randomBytes(12).toString('hex');
let created=false;
try{
  await Promise.all([first.connect(),second.connect()]);
  const server=await first.query<{host:string}>('SELECT host(inet_server_addr()) AS host',[]);
  assert.equal(server.rows[0].host,'127.0.0.1');
  await first.query('CREATE SCHEMA '+schema,[]);
  created=true;
  await Promise.all([first.query('SET search_path TO '+schema,[]),second.query('SET search_path TO '+schema,[])]);
  await first.query(postgresIntakeMigration,[]);
  const owner={tenant:'test',actor:'operator'};
  let now=1_800_000_000_000;
  const a=new PostgresIntake(first,()=>now),b=new PostgresIntake(second,()=>now);
  const event={channel:'slack',installation:'test',thread:'proof',messageId:'1',text:'synthetic fixture'} as const;
  const received=await Promise.all([a.receive(owner,event,'mock',1000,true),b.receive(owner,event,'mock',1000,true)]);
  assert.equal(received[0].task.id,received[1].task.id);
  assert.equal(received.filter(x=>!x.duplicate).length,1);
  const task=received[0].task;
  const aa=new PostgresExecutionRepository(first,()=>now),bb=new PostgresExecutionRepository(second,()=>now);
  const decision={approvalId:task.approval!.id,actionDigest:task.approval!.actionDigest,decision:'approve'} as const;
  const decisions=await Promise.all([aa.decideApproval(owner,task.id,decision),bb.decideApproval(owner,task.id,decision)]);
  assert.ok(decisions.every(item=>item?.approval?.state==='approved'));
  const awarded=await Promise.all([aa.begin(owner,task.id),bb.begin(owner,task.id)]);
  assert.equal(awarded.filter(Boolean).length,1);
  await aa.attach(owner,task.id,'exec-only');
  const begunAt=now;
  for(const offset of [0,1000,3000,7000]){
    now=begunAt+offset;
    assert.equal(await aa.claimRecoveryProbe(owner,task.id),true);
    await aa.deferRecovery(owner,task.id);
  }
  const due=begunAt+127_000;
  assert.deepEqual((await aa.get(owner,task.id))?.recovery,{pausedUntil:due});
  assert.equal(await bb.claimRecoveryProbe(owner,task.id),false);
  now=due;
  const checks=await Promise.all([aa.claimRecoveryProbe(owner,task.id),bb.claimRecoveryProbe(owner,task.id)]);
  assert.equal(checks.filter(Boolean).length,1);
  assert.equal(await bb.claimRecoveryProbe(owner,task.id),false);
  await aa.clearRecovery(owner,task.id);
  assert.equal((await bb.get(owner,task.id))?.recovery,undefined);
  await Promise.all([
    aa.finish(owner,task.id,'exec-only',{state:'succeeded',summary:'not delivered'}),
    bb.finish(owner,task.id,'exec-only',{state:'succeeded',summary:'not delivered'}),
  ]);
  const trace=await bb.trace(owner,task.id,0);
  assert.deepEqual(trace.map(row=>row.state),['queued','pending','approved','submitting','running','succeeded']);
  assert.deepEqual(trace.map(row=>row.seq),trace.map((_,i)=>i+1));
  assert.deepEqual(await bb.trace({...owner,actor:'other'},task.id,0),[]);
  await first.query(postgresIntakeMigration,[]);
  assert.deepEqual(await bb.trace(owner,task.id,0),trace);
  const additional=await a.receive(owner,{...event,messageId:'2'},'mock',undefined,true);
  await aa.begin(owner,additional.task.id);
  await aa.attach(owner,additional.task.id,'second-exec');
  await aa.finish(owner,additional.task.id,'second-exec',{state:'cancelled'});
  const outboxes=[new PostgresOutbox(first),new PostgresOutbox(second)];
  const receipts=await first.query<{id:string}>('SELECT id FROM rundo_outbox ORDER BY id',[]);
  assert.equal(receipts.rows.length,2);
  await first.query('BEGIN',[]);
  try{
    await first.query('SELECT id FROM rundo_outbox WHERE id=$1 FOR UPDATE',[receipts.rows[0].id]);
    const live=await outboxes[1].claimDelivery({tenant:'test',channel:'slack',installation:'test'},now,5000,3);
    assert.equal(live?.id,receipts.rows[1].id); // A separately locked row must not block this receiver.
    assert.equal(live?.thread,'proof');
  }finally{await first.query('ROLLBACK',[]);}
  console.log('真实回环 PostgreSQL 双连接验证通过：接单去重、审批重投、单次执行、熔断探测与 SKIP LOCKED 回执领取。');
}finally{
  if(created)await first.query('DROP SCHEMA '+schema+' CASCADE',[]);
  await Promise.allSettled([first.end(),second.end()]);
}
