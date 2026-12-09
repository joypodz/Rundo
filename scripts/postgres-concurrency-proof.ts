import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {createRequire} from 'node:module';
import {PostgresArtifacts,postgresArtifactMigration} from '../tests/helpers/server/data/postgres-artifacts.ts';
import {PostgresChildren} from '../tests/helpers/server/data/postgres-children.ts';
import {PostgresExecutionRepository} from '../tests/helpers/server/data/postgres-execution.ts';
import {postgresIntakeMigration,PostgresIntake} from '../tests/helpers/server/data/postgres-intake.ts';
import {PostgresOutbox,type Queryable} from '../tests/helpers/server/data/postgres-outbox.ts';
import {PostgresMockSteering,postgresMockSteeringMigration} from '../tests/helpers/server/data/postgres-mock-steering.ts';
import {PostgresWorkbookNotes,postgresWorkbookNoteMigration} from '../tests/helpers/server/data/postgres-workbook-notes.ts';
import {PostgresMockDriver,postgresMockExecutionMigration} from '../tests/helpers/server/postgres-mock-driver.ts';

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
  await first.query(postgresMockExecutionMigration,[]);
  let providerNow=1000;
  const simulators=[new PostgresMockDriver(first,()=>providerNow),new PostgresMockDriver(second,()=>providerNow)];
  const job={runId:'provider-proof',idempotencyKey:'provider-proof:start',prompt:'synthetic provider input'};
  const original=await Promise.all(simulators.map(simulator=>simulator.start(job)));
  assert.deepEqual(original[0],original[1]);
  await assert.rejects(simulators[1].start({...job,prompt:'different'}),/不同内容/);
  providerNow=1200;await simulators[0].requestCancel(original[0].externalId);
  providerNow=2000;
  assert.deepEqual(await simulators[1].lookup(job.idempotencyKey),original[0]);
  assert.deepEqual(await simulators[1].getStatus(original[0].externalId),{state:'cancelled'});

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

  let childNow=now+10_000;
  const kids=[new PostgresChildren(first,()=>childNow),new PostgresChildren(second,()=>childNow)];
  const runners=[new PostgresExecutionRepository(first,()=>childNow),new PostgresExecutionRepository(second,()=>childNow)];
  const makeRoot=async()=>{
    const {task}=await a.receive(owner,{...event,channel:'cli',messageId:randomUUID()},'mock');
    assert.equal(await runners[0].begin(owner,task.id),true);
    await runners[0].attach(owner,task.id,randomUUID());
    return task.id;
  };
  const denied=await a.receive(owner,{...event,messageId:randomUUID()},'mock',undefined,true);
  assert.equal(await runners[0].begin(owner,denied.task.id),true);
  await runners[0].attach(owner,denied.task.id,'not-a-child-parent');
  assert.equal(await kids[0].spawn(owner,denied.task.id,{requestId:randomUUID(),prompt:'fixture'},'mock'),undefined);
  const root=await makeRoot();
  await first.query(postgresArtifactMigration,[]);
  const files=new PostgresArtifacts(first);
  const attachment=await files.writeMockArtifact(owner,root,{requestId:randomUUID(),name:'grant.txt',text:'hidden fixture body'});
  const extra=await files.writeMockArtifact(owner,root,{requestId:randomUUID(),name:'second.txt',text:'hidden fixture body'});
  const foreignRoot=await makeRoot();
  const foreignFile=await files.writeMockArtifact(owner,foreignRoot,{requestId:randomUUID(),name:'foreign.txt',text:'elsewhere'});
  assert.ok(attachment&&extra&&foreignFile);
  const childRequest={requestId:randomUUID(),prompt:'synthetic child',artifactRefs:[attachment.ref,extra.ref]};
  const [childA,childB]=await Promise.all(kids.map((x,i)=>x.spawn(owner,root,{...childRequest,artifactRefs:i?[...childRequest.artifactRefs].reverse():childRequest.artifactRefs},'mock')));
  assert.ok(childA&&childB);
  assert.equal(childA.id,childB.id);
  assert.equal([childA,childB].filter(x=>!x.duplicate).length,1);
  assert.equal(await kids[0].spawn({...owner,actor:'foreign'},root,childRequest,'mock'),undefined);
  assert.equal(await kids[1].list({...owner,actor:'foreign'},root),undefined);
  await assert.rejects(kids[0].spawn(owner,root,{...childRequest,prompt:'mismatched'},'mock'),/不同请求/);
  await assert.rejects(kids[0].spawn(owner,root,{...childRequest,artifactRefs:[extra.ref]},'mock'),/不同请求/);
  await assert.rejects(kids[0].spawn(owner,root,{...childRequest,requestId:randomUUID(),artifactRefs:[foreignFile.ref]},'mock'),/父任务授权范围/);
  const inputs=await kids[1].inputs(owner,childA.id);
  assert.deepEqual(inputs?.map(a=>a.ref).sort(),[attachment.ref,extra.ref].sort());
  assert.doesNotMatch(JSON.stringify(inputs),/hidden fixture body/);
  assert.equal(await kids[1].inputs({...owner,actor:'foreign'},childA.id),undefined);
  const allowChild=async(id:string)=>{
    const gate=(await runners[0].get(owner,id))!.approval!;
    await runners[0].decideApproval(owner,id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
  };
  assert.equal(await runners[0].begin(owner,childA.id),false);
  await allowChild(childA.id);
  assert.equal(await runners[0].begin(owner,childA.id),true);
  await runners[0].attach(owner,childA.id,'child-exec');
  const grand=await kids[0].spawn(owner,childA.id,{requestId:randomUUID(),prompt:'synthetic grandchild',artifactRefs:[attachment.ref]},'mock');
  assert.ok(grand);
  assert.deepEqual(await kids[1].inputs(owner,grand.id),[{ref:attachment.ref,name:'grant.txt',bytes:19}]);
  await allowChild(grand.id);
  assert.equal(await runners[0].begin(owner,grand.id),true);
  await runners[0].attach(owner,grand.id,'grand-exec');
  await assert.rejects(kids[1].spawn(owner,grand.id,childRequest,'mock'),/最大深度/);
  assert.deepEqual((await runners[0].taskTree(owner,childA.id)).map(x=>[x.id,x.depth]),[[childA.id,0],[grand.id,1]]);
  const contender=async(k:PostgresChildren)=>{
    let admitted=0;
    for(let i=0;i<5;i++){
      try{await k.spawn(owner,root,{requestId:randomUUID(),prompt:'synthetic sibling'},'mock');admitted++;}
      catch(error){assert.match(String(error),/超过会话树子任务总数/);}
    }
    return admitted;
  };
  assert.equal((await Promise.all(kids.map(contender))).reduce((sum,n)=>sum+n,0),6);
  assert.equal((await runners[0].taskTree(owner,root)).length,9);
  assert.equal((await runners[0].flagCancel(owner,root))?.state,'cancel_requested');
  assert.equal((await runners[1].get(owner,childA.id))?.state,'cancel_requested');
  assert.equal((await runners[1].get(owner,grand.id))?.state,'cancel_requested');
  assert.equal((await kids[1].list(owner,root))?.filter(c=>c.approvalState==='withdrawn').length,6);
  assert.equal((await runners[1].get(owner,grand.id))?.externalId,'grand-exec');
  assert.equal((await first.query<{count:string}>("SELECT count(*) FROM rundo_outbox WHERE task_id=$1",[grand.id])).rows[0].count,'0');

  const otherRoot=await makeRoot();
  const expiry=await kids[1].spawn(owner,otherRoot,{requestId:randomUUID(),prompt:'lease proof'},'mock');
  assert.ok(expiry);await allowChild(expiry.id);
  childNow+=50_000;
  assert.deepEqual(await kids[1].renew(owner,expiry.id),{expiresAt:childNow+300_000});
  childNow+=300_000;
  assert.equal(await runners[0].begin(owner,expiry.id),false);
  await assert.rejects(kids[1].renew(owner,expiry.id),/不可续期/);
  await kids[0].expire();
  assert.equal((await runners[1].get(owner,expiry.id))?.state,'cancelled');

  const raceRoot=await makeRoot(),raceTask=(await runners[0].get(owner,raceRoot))!;
  const race=await Promise.allSettled([
    kids[1].spawn(owner,raceRoot,{requestId:randomUUID(),prompt:'admission race'},'mock'),
    runners[0].finish(owner,raceRoot,raceTask.externalId!,{state:'succeeded',summary:'fixture'}),
  ]);
  assert.equal(race[1].status,'fulfilled');
  if(race[0].status==='fulfilled'&&race[0].value)
    assert.equal((await runners[0].get(owner,race[0].value.id))?.state,'cancelled');
  else assert.ok(race[0].status==='rejected'&&/父任务尚未运行/.test(String(race[0].reason)));
  const telegram={channel:'telegram',installation:'telegram-fixture'} as const;
  const replaying={...event,...telegram,messageId:'telegram-update',thread:'-1000712345:42:81'};
  const competing=await Promise.allSettled([
    a.receive(owner,replaying,'mock',undefined,true),
    b.receive(owner,{...replaying,thread:'-1000712345:42:82'},'mock',undefined,true),
  ]);
  const winner=competing.find(x=>x.status==='fulfilled');
  assert.ok(winner&&winner.status==='fulfilled');
  assert.equal(competing.filter(x=>x.status==='fulfilled').length,1);
  const winnerId=winner.value.task.id;
  assert.equal(await aa.begin(owner,winnerId),true);
  await aa.attach(owner,winnerId,'telegram-concurrency-proof');
  await aa.finish(owner,winnerId,'telegram-concurrency-proof',{state:'succeeded',summary:'synthetic'});
  const send=await outboxes[0].claimDelivery({tenant:owner.tenant,...telegram},now,1000,2);
  assert.equal(send?.id,winnerId+':terminal');
  assert.equal(await outboxes[1].ackMockReceipt(owner,winner.value.task.thread,send!.id,telegram),undefined);
  assert.deepEqual(await outboxes[1].mockReceipts(owner,winner.value.task.thread,telegram),[]);
  const tgScope={tenant:owner.tenant,...telegram};
  const recovered=await outboxes[1].claimDelivery(tgScope,now+1001,1000,1);
  assert.equal(recovered,undefined);
  assert.equal(await outboxes[0].settleDelivery(send!.id,send!.token,{state:'sent',receipt:'too-late'}),false);
  const reviewed=await first.query<{state:string;attempts:number}>('SELECT state,attempts FROM rundo_outbox WHERE id=$1',[send!.id]);
  assert.deepEqual(reviewed.rows,[{state:'review',attempts:1}]);
  assert.deepEqual(await outboxes[1].reviewMockReceipts(owner,winner.value.task.thread,telegram),
    [{id:send!.id,taskId:winnerId,taskState:'succeeded',attempts:1}]);
  assert.deepEqual(await outboxes[1].reviewMockReceipts({...owner,actor:'foreign'},winner.value.task.thread,telegram),[]);
  assert.deepEqual(await outboxes[1].reviewMockReceipts(owner,'-1000712345:42:99',telegram),[]);
  assert.equal(await outboxes[1].ackMockReceipt(owner,winner.value.task.thread,send!.id,telegram),undefined);
  await first.query(postgresWorkbookNoteMigration,[]);
  const {task:workbookTask}=await a.receive(owner,{channel:'cli',installation:'proof',thread:'internal',messageId:randomUUID(),text:'synthetic workbook'},
    'preview-mock');
  const notes=[new PostgresWorkbookNotes(first),new PostgresWorkbookNotes(second)];
  const digest='a'.repeat(64),draft={requestId:randomUUID(),cell:'A1',note:'synthetic private note'};
  const noteReplay=await Promise.all(notes.map(repo=>repo.writeMockWorkbookNote(owner,workbookTask.id,digest,draft)));
  assert.deepEqual(noteReplay.map(row=>row?.duplicate).sort(),[false,true]);
  const filled=await Promise.allSettled(Array.from({length:33},(_,i)=>
    notes[i%2].writeMockWorkbookNote(owner,workbookTask.id,digest,{...draft,requestId:randomUUID()})));
  assert.equal(filled.filter(result=>result.status==='fulfilled').length,31);
  assert.ok(filled.filter(result=>result.status==='rejected').every(result=>/批注上限/.test(String(result.reason))));
  assert.equal((await notes[0].mockWorkbookNotes(owner,workbookTask.id,digest))?.length,32);
  assert.equal(await notes[1].mockWorkbookNotes({...owner,actor:'other'},workbookTask.id,digest),undefined);
  const channel={channel:'slack',installation:'slack-fixture',thread:'CFIXTURE:proof',text:'synthetic stop suite'} as const;
  const authentic=(messageId=randomUUID())=>({...channel,messageId});
  const target=(await a.receive(owner,authentic(),'preview-mock',undefined,true)).task.id;
  const other=(await a.receive(owner,authentic(),'preview-mock',50_000,true)).task.id;
  const replay=authentic();
  assert.equal(await a.stopFromMockThread({...owner,actor:'stranger'},replay,target),undefined);
  assert.equal(await a.stopFromMockThread(owner,{...replay,thread:'CFIXTURE:other'},target),undefined);
  assert.equal(await a.stopFromMockThread(owner,{...replay,installation:'wrong'},target),undefined);
  assert.equal(await aa.begin(owner,target),true);
  // Submission acknowledgement was lost: record stop intent without a terminal event.
  const stopped=await Promise.all([a,b].map(db=>db.stopFromMockThread(owner,replay,target)));
  assert.deepEqual(stopped.map(row=>row?.duplicate).sort(),[false,true]);
  assert.ok(stopped.every(row=>row?.state==='submitting'));
  assert.equal((await aa.get(owner,target))?.cancelPending,1);
  assert.equal((await aa.get(owner,target))?.externalId,null);
  await assert.rejects(b.stopFromMockThread(owner,replay,other),/已绑定/);
  await assert.rejects(b.receive(owner,replay,'preview-mock',undefined,true),/用于控制/);
  await aa.attach(owner,target,'original-stop-execution');
  assert.equal((await aa.get(owner,target))?.state,'cancel_requested');
  assert.equal((await aa.get(owner,other))?.approval?.state,'pending');
  await aa.finish(owner,target,'wrong-execution',{state:'cancelled'});
  assert.equal((await aa.get(owner,target))?.state,'cancel_requested');
  await aa.finish(owner,target,'original-stop-execution',{state:'cancelled'});
  assert.deepEqual(await b.stopFromMockThread(owner,replay,target),{taskId:target,state:'cancelled',duplicate:true});
  const collision=authentic();
  const raceStop=await Promise.allSettled([a.receive(owner,collision,'preview-mock',50_000,true),b.stopFromMockThread(owner,collision,other)]);
  assert.equal(raceStop.filter(result=>result.status==='fulfilled').length,1);
  if(raceStop[0].status==='fulfilled'){
    assert.match(String((raceStop[1] as PromiseRejectedResult).reason),/已绑定/);
    assert.equal((await aa.get(owner,other))?.state,'queued');
  }else assert.match(String(raceStop[0].reason),/用于控制/);
  const stoppedQueued=await b.stopFromMockThread(owner,authentic(),other);
  assert.equal(stoppedQueued?.state,'cancelled');
  assert.equal((await aa.get(owner,other))?.approval?.state,'withdrawn');
  const isolatedEvent=authentic();
  const internalTask=(await a.receive(owner,{channel:'web',installation:'preview',thread:'web-console',text:'internal fixture',
    messageId:randomUUID()},'preview-mock')).task;
  assert.equal(await a.stopFromMockThread(owner,isolatedEvent,internalTask.id),undefined);
  assert.equal((await aa.get(owner,internalTask.id))?.state,'queued');
  const history=await first.query<{count:number}>('SELECT count(*)::int AS count FROM rundo_mock_channel_controls WHERE task_id=$1',[target]);
  assert.equal(history.rows[0].count,1);
  const cap=await Promise.allSettled(Array.from({length:33},(_,index)=>[a,b][index%2].stopFromMockThread(owner,authentic(),target)));
  assert.equal(cap.filter(result=>result.status==='fulfilled').length,31);
  assert.ok(cap.filter(result=>result.status==='rejected').every(result=>/达到上限/.test(String(result.reason))));
  assert.equal((await aa.trace(owner,target,0)).filter(row=>row.state==='cancelled').length,1);
  const gitOwner={tenant:'github-fixture-proof',actor:'operator'};
  const comment={channel:'github',installation:'github-fixture',thread:'github-71001:41',
    messageId:'comment-76001',text:'synthetic GitHub concurrency'} as const;
  const borrow=(client:PgClient)=>async()=>({query:client.query.bind(client),release(){}});
  const from=[borrow(first),borrow(second)];
  const delivery=randomUUID(),otherDelivery=randomUUID();
  const results=await Promise.all([a,b].map((intake,index)=>intake.receiveMockGitHub(gitOwner,comment,
    index?otherDelivery:delivery,200_000,from[index])));
  assert.equal(results[0].task.id,results[1].task.id);
  assert.equal(results.filter(result=>!result.duplicate).length,1);
  assert.ok(results.every(result=>result.task.approval?.state==='pending'));
  await assert.rejects(b.receiveMockGitHub(gitOwner,{...comment,thread:'github-71001:42'},randomUUID(),200_000,from[1]),/其他议题/);
  const shared=randomUUID();
  const collisionResults=await Promise.allSettled([a,b].map((intake,index)=>intake.receiveMockGitHub(gitOwner,
    {...comment,messageId:index?'comment-76002':'comment-76003'},shared,200_000,from[index])));
  assert.equal(collisionResults.filter(result=>result.status==='fulfilled').length,1);
  assert.ok(collisionResults.filter(result=>result.status==='rejected').every(result=>/其他评论/.test(String(result.reason))));
  assert.equal((await first.query<{n:number}>('SELECT count(*)::int AS n FROM rundo_tasks WHERE tenant=$1',[gitOwner.tenant])).rows[0].n,2);
  assert.equal((await first.query<{n:number}>('SELECT count(*)::int AS n FROM rundo_mock_github_deliveries WHERE tenant=$1',[gitOwner.tenant])).rows[0].n,3);
  const gitTarget=results[0].task.id,stopComment={...comment,messageId:'comment-76004',text:'/rundo-stop '+gitTarget};
  const controls=await Promise.all([a,b].map((intake,index)=>intake.stopMockGitHub(gitOwner,
    stopComment,randomUUID(),gitTarget,from[index])));
  assert.deepEqual(controls.map(reply=>reply?.duplicate).sort(),[false,true]);
  assert.ok(controls.every(reply=>reply?.state==='cancelled'));
  assert.equal((await aa.get(gitOwner,gitTarget))?.approval?.state,'withdrawn');
  assert.equal((await first.query<{n:number}>('SELECT count(*)::int AS n FROM rundo_mock_channel_controls WHERE task_id=$1',[gitTarget])).rows[0].n,1);
  await first.query(postgresMockSteeringMigration,[]);
  const steeringTask=(await a.receive(owner,{channel:'cli',installation:'steer-proof',thread:'synthetic-private',
    messageId:randomUUID(),text:'synthetic steering task'},'preview-mock')).task;
  assert.equal(await aa.begin(owner,steeringTask.id),true);
  const steeringExecution='steer-proof-'+randomUUID();
  await aa.attach(owner,steeringTask.id,steeringExecution);
  let steeringNow=1_800_000_000_000;
  const forks=[first,second].map(db=>new PostgresMockSteering(db,()=>steeringNow));
  const firstOrdinary=(await forks[0].enqueue(owner,steeringTask.id,randomUUID(),'synthetic ordinary first','delegated'))!;
  async function fill(conn:PostgresMockSteering){
    let count=0;
    for(let i=0;i<4;i++){
      try{await conn.enqueue(owner,steeringTask.id,randomUUID(),'synthetic other delegate','delegated');count++;}
      catch(error){assert.match(String(error),/达到上限|已达上限/);}
    }
    return count;
  }
  assert.equal((await Promise.all(forks.map(fill))).reduce((sum,n)=>sum+n,0),6);
  const operatorRequest=randomUUID();
  const receivedSteer=await Promise.all(forks.map(db=>db.enqueue(owner,steeringTask.id,operatorRequest,
    'synthetic operator priority','operator')));
  assert.equal(receivedSteer[0]?.id,receivedSteer[1]?.id);
  assert.deepEqual(receivedSteer.map(result=>result?.duplicate).sort(),[false,true]);
  const claimed=await Promise.all(forks.map(db=>db.claim(owner,steeringTask.id)));
  assert.deepEqual(claimed.filter(Boolean),[{id:receivedSteer[0]!.id,instruction:'synthetic operator priority',executionId:steeringExecution}]);
  assert.equal(await forks[1].settle(owner,steeringTask.id,receivedSteer[0]!.id,steeringExecution,'acknowledged'),true);
  const following=await forks[1].claim(owner,steeringTask.id);
  assert.equal(following?.id,firstOrdinary.id);
  steeringNow+=10_000;
  assert.equal(await forks[0].claim(owner,steeringTask.id),undefined);
  assert.equal(await forks[1].settle(owner,steeringTask.id,firstOrdinary.id,steeringExecution,'acknowledged'),false);
  assert.equal((await aa.flagCancel(owner,steeringTask.id))?.state,'cancel_requested');
  const steeringTimeline=await forks[1].timeline(owner,steeringTask.id);
  assert.equal(steeringTimeline.filter(row=>row.state==='review').length,1);
  assert.equal(steeringTimeline.filter(row=>row.state==='cancelled').length,6);
  assert.doesNotMatch(JSON.stringify(steeringTimeline),/synthetic|steer-proof/);
  console.log('真实回环 PostgreSQL 双连接验证通过：接单去重、审批重投、单次执行、Mock 执行并发去重、子任务并发预算、熔断探测、SKIP LOCKED 回执领取、XLSX 批注并发上限、签名原线程控制的接单竞争、停止重放与 GitHub 合成接单与停止并发去重、独立转向队列人工优先。');
}finally{
  if(created)await first.query('DROP SCHEMA '+schema+' CASCADE',[]);
  await Promise.allSettled([first.end(),second.end()]);
}
