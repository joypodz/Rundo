import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {createServer} from 'node:net';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {sampleWorkbook} from './sample-workbook.ts';
import {seedMockChildLog} from './fixtures/child-log.ts';

const usage='用法：node scripts/postgres-preview-proof.ts --isolated-synthetic [--abrupt-writer | --mock-steering | --schedule-snapshots]（固定回环主机和测试角色）';
if(process.argv.length===3&&process.argv[2]==='--help'){console.log(usage);process.exit(0);}
const abrupt=process.argv.length===4&&process.argv[3]==='--abrupt-writer';
const steeringMode=process.argv.length===4&&process.argv[3]==='--mock-steering';
const snapshotMode=process.argv.length===4&&process.argv[3]==='--schedule-snapshots';
const browser=process.env.RUNDO_PG_PROOF_BROWSER,playwright=process.env.RUNDO_PG_PROOF_PLAYWRIGHT_ROOT;
if((browser||playwright)&&(!snapshotMode||!browser?.startsWith('/')||!playwright?.startsWith('/')))throw Error(usage);
if((process.argv.length!==3&&!abrupt&&!steeringMode&&!snapshotMode)||process.argv[2]!=='--isolated-synthetic')throw Error(usage);
const password=process.env.RUNDO_PG_PROOF_PASSWORD,pgPort=Number(process.env.RUNDO_PG_PROOF_PORT);
if(!password||!(/^[A-Za-z0-9_-]{24,128}$/).test(password)||!Number.isSafeInteger(pgPort)||pgPort<1025||pgPort>65535)
  throw Error('请先启动独立回环测试库并提供一次性的合成密码。');
async function availablePort(){
  const holder=createServer().listen(0,'127.0.0.1');
  await once(holder,'listening');
  const port=(holder.address() as {port:number}).port;
  await new Promise<void>(resolve=>holder.close(()=>resolve()));
  return port;
}
const root=fileURLToPath(new URL('../',import.meta.url)),entry=join(root,'tests','helpers','rundo-preview-cli.ts');
const requirePg=createRequire(join(root,'apps','server','package.json'));
const {Client}=requirePg('pg') as {Client:new(options:Record<string,unknown>)=>{
  connect():Promise<void>;
  query<T extends Record<string,unknown>={version:number;host:string;role:string}>(sql:string,params?:unknown[]):Promise<{rows:T[]}>;
  end():Promise<void>;
}};
const connectionString='postgresql://rundo_proof:'+encodeURIComponent(password)+'@127.0.0.1:'+pgPort+'/postgres';
const engine=new Client({connectionString,connectionTimeoutMillis:2000,statement_timeout:2000});
let engineVersion=0;
try{
  await engine.connect();
  const result=await engine.query("SELECT current_setting('server_version_num')::int AS version,host(inet_server_addr()) AS host,current_user AS role");
  const target=result.rows[0];
  if(!target||target.host!=='127.0.0.1'||target.role!=='rundo_proof'||target.version<170000||target.version>=180000)
    throw Error('目标不是隔离 PostgreSQL 17 测试库');
  engineVersion=target.version;
}catch{throw Error('无法确认独立回环 PostgreSQL 17 测试库。没有启动应用或回退到 SQLite。');}
finally{await engine.end().catch(()=>{});}
const work=await mkdtemp(join(tmpdir(),'rundo-pg-preview-proof-'));
const port=await availablePort(),origin='http://127.0.0.1:'+port;
const schema='rundo_proof_'+randomBytes(10).toString('hex'),token=randomBytes(32).toString('hex');
const fixtureSecret=randomBytes(32).toString('hex'),completionSecret=randomBytes(32).toString('hex');
const env={PATH:'/usr/bin:/bin',LANG:'C.UTF-8',HOME:work,TMPDIR:work,PORT:String(port),RUNDO_STORAGE_BACKEND:'postgres',RUNDO_POSTGRES_SCHEMA:schema,
  ...(steeringMode?{RUNDO_MOCK_PG_STEERING:'1',RUNDO_MOCK_PG_COMPLETION_SECRET:completionSecret}:{}),
  ...(snapshotMode?{RUNDO_MOCK_PG_SCHEDULE_SNAPSHOTS:'1'}:{}),
  ...(browser&&playwright?{RUNDO_WEB_ASSETS:'built'}:{}),
  RUNDO_MOCK_CHANNEL_SECRET:fixtureSecret,
  RUNDO_POSTGRES_URL:connectionString,
  RUNDO_PREVIEW_TOKEN:token,RUNDO_DATA_DIR:join(work,'unused'),RUNDO_PREVIEW_APPROVAL:'1',RUNDO_MOCK_MCP_WRITE:'1'};
const start=()=>spawn(process.execPath,[entry,'up','--local'],{cwd:root,env,stdio:'ignore'});
let child=start(),exited=once(child,'exit');
let observer:ReturnType<typeof spawn>|undefined,observerExited:ReturnType<typeof once>|undefined;
async function stop(){
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
  const guard=setTimeout(()=>child.kill('SIGKILL'),3000);
  try{await exited;}finally{clearTimeout(guard);}
}
const exec=promisify(execFile);
const call=async(path:string,data?:unknown,authorized=true,extra:Record<string,string>={})=>{
  return fetch(origin+path,{method:data===undefined?'GET':'POST',body:data===undefined?undefined:JSON.stringify(data),
    headers:{authorization:authorized?'Bearer '+token:'','content-type':'application/json',...extra},redirect:'error',signal:AbortSignal.timeout(3000)});
};
const signedCompletion=(id:string,executionId:string,options:{seq?:number;authorized?:boolean;wrongDomain?:boolean;expired?:boolean;callback?:boolean}={})=>{
  const body={externalId:executionId,seq:options.seq??1,operation:'request-completion'};
  const time=String(Date.now()-(options.expired?360_000:0));
  const domain=options.wrongDomain?'rundo/mock-agent/v1':'rundo/mock-completion/v1';
  const signature=createHmac('sha256',Buffer.from(completionSecret,'hex'))
    .update(domain+'\n'+id+'\n'+time+'\n').update(JSON.stringify(body)).digest('hex');
  return call('/v1/mock/tasks/'+id+(options.callback?'/agent-callback':'/request-completion'),body,options.authorized??true,
    {'x-rundo-agent-time':time,'x-rundo-agent-signature':'v1='+signature});
};
async function ready(){
  let healthy=false;
  for(let i=0;i<100;i++){
    if(child.exitCode!==null)break;
    const health=await call('/health').then(async r=>r.ok&&((await r.json()) as {storage:string}).storage==='postgres').catch(()=>false);
    if(health){healthy=true;break;}
    await delay(30);
  }
  assert.equal(healthy,true,'PostgreSQL preview ready');
}
try{
  await ready();
  await assert.rejects(stat(env.RUNDO_DATA_DIR));
  await assert.rejects(exec(process.execPath,[entry,'up','--local'],{env:{...env,PORT:String(await availablePort())},timeout:6000}),
    err=>err instanceof Error&&/已有实例占用 schema/.test(String((err as {stderr?:unknown}).stderr)));
  const badPassword=password+'-invalid';
  await assert.rejects(exec(process.execPath,[entry,'up','--local'],{env:{...env,PORT:String(await availablePort()),
    RUNDO_POSTGRES_SCHEMA:schema+'_bad',
    RUNDO_POSTGRES_URL:'postgresql://rundo_proof:'+encodeURIComponent(badPassword)+'@127.0.0.1:'+pgPort+'/postgres',
  },timeout:6000}),err=>{
    const stderr=String((err as {stderr?:unknown}).stderr);
    return /不会改用 SQLite/.test(stderr)&&!stderr.includes(badPassword);
  });
  assert.equal((await call('/v1/mock/capabilities',undefined,false)).status,401);
  const observerPort=await availablePort(),observerOrigin='http://127.0.0.1:'+observerPort;
  const observerToken=randomBytes(32).toString('hex');
  const observerScript=join(root,'scripts','postgres-observer.ts');
  const observerEnv={...env,PORT:String(observerPort),RUNDO_POSTGRES_OBSERVER_TOKEN:observerToken};
  await assert.rejects(exec(process.execPath,[observerScript,'--local-read-only'],{
    env:{...observerEnv,RUNDO_POSTGRES_SCHEMA:schema+'_cold'},timeout:6000,
  }),error=>/没有迁移或启动写入实例/.test(String((error as {stderr?:unknown}).stderr)));
  observer=spawn(process.execPath,[observerScript,'--local-read-only'],{cwd:root,env:observerEnv,stdio:'ignore'});
  observerExited=once(observer,'exit');
  const observe=(path:string,method='GET',credential=observerToken)=>fetch(observerOrigin+path,{
    method,headers:{authorization:'Bearer '+credential},redirect:'error',signal:AbortSignal.timeout(2500),
  });
  let observerReady=false;
  for(let i=0;i<100;i++){
    if(observer.exitCode!==null)break;
    observerReady=await observe('/health').then(async response=>response.ok&&
      ((await response.json()) as {readOnly:boolean;mode:string}).mode==='mock-observer').catch(()=>false);
    if(observerReady)break;
    await delay(25);
  }
  assert.equal(observerReady,true);
  assert.equal((await observe('/v1/tasks','POST')).status,405);
  assert.equal((await observe('/__test/workspace')).status,404);
  assert.match(await (await observe('/observer')).text(),/只读观察/);
  const diagnostic=await exec(process.execPath,[entry,'doctor','--capabilities'],{env,timeout:5000});
  const viewCaps=JSON.parse(diagnostic.stdout) as {storage:string;driver:{steering:boolean};local:{devices:boolean;channelFixture:boolean;githubFixture?:boolean;workbookNotes?:boolean;mockCompletionIntent?:boolean;agentCallbacks:boolean;scheduleSnapshots?:boolean;schedules:boolean};realProviders:boolean};
  assert.equal(viewCaps.driver.steering,steeringMode);
  assert.equal(viewCaps.local.mockCompletionIntent,steeringMode?true:undefined);
  assert.equal(viewCaps.local.agentCallbacks,false);
  assert.equal(viewCaps.storage,'postgres');assert.equal(viewCaps.local.devices,false);
  assert.equal(viewCaps.local.channelFixture,true);assert.equal(viewCaps.local.githubFixture,true);assert.equal(viewCaps.local.workbookNotes,true);assert.equal(viewCaps.realProviders,false);
  const snapshots='/v1/mock/schedule-snapshots';
  assert.equal(viewCaps.local.scheduleSnapshots,snapshotMode?true:undefined);
  assert.equal(viewCaps.local.schedules,false);
  const reader=new Client({connectionString,connectionTimeoutMillis:2000,statement_timeout:3000});
  await reader.connect();
  const snapshotId=randomUUID();
  try{
    await reader.query('SET search_path TO '+schema);
    if(!snapshotMode){
      assert.equal((await call(snapshots)).status,404);
      const tables=await reader.query("SELECT to_regclass('rundo_mock_schedule_snapshots') IS NULL AS absent");
      assert.deepEqual(tables.rows,[{absent:true}]);
    }else{
      assert.equal((await call(snapshots,undefined,false)).status,401);
      assert.equal((await call(snapshots+'?actor=elsewhere')).status,400);
      assert.equal((await call(snapshots,{})).status,404);
      assert.equal((await call('/v1/mock/schedules',{action:'run'})).status,404);
      assert.equal((await call('/v1/mock/observe-proposals')).status,404);
      const now=Date.now();
      await reader.query(`INSERT INTO rundo_mock_schedule_snapshots VALUES
        ($1,'preview','owner','observe','scheduled',0,2,$4,$5),
        ($2,'preview','foreign','observe','scheduled',0,2,$4,$5),
        ($3,'preview','owner','readonly','complete',2,2,$6,$7)`,
        [snapshotId,randomUUID(),randomUUID(),now-3000,now-2000,now+60_000,now+90_000]);
      const response=await call(snapshots);
      assert.equal(response.headers.get('cache-control'),'no-store');
      assert.deepEqual(await response.json(),{v:1,mockOnly:true,readOnly:true,executable:false,hasMore:false,
        snapshots:[{id:snapshotId,mode:'observe',state:'scheduled',issuedRuns:0,maxRuns:2,expired:true}]});
    }
  }finally{await reader.end();}
  if(browser&&playwright){
    let browserStage='加载浏览器验收';
    try{
      const {provePostgresScheduleBrowser}=await import('./fixtures/postgres-schedule-browser.ts');
      const version=await provePostgresScheduleBrowser(origin,token,browser,playwright,name=>{browserStage=name;});
      console.log(JSON.stringify({chromium:version,storage:'postgres',readOnlyScheduleSnapshots:true,lockCleanup:true}));
    }catch{throw Error('PostgreSQL 巡检快照浏览器验收未通过：'+browserStage+'。未输出令牌或浏览器日志。');}
  }
  const fast=await call('/v1/mock/fast-text',{v:1,operation:'count',text:'Rundo'});
  assert.deepEqual(await fast.json(),{v:1,lane:'mock-text-only',sandboxAllocated:false,modelCalled:false,
    result:{codePoints:5,lines:1,bytes:5}});
  const upload=await fetch(origin+'/v1/mock/workbook-preview',{
    method:'POST',signal:AbortSignal.timeout(1500),body:new Uint8Array(sampleWorkbook()),
    headers:{authorization:'Bearer '+token,'content-type':'application/octet-stream'},
  });
  assert.equal(upload.status,200);
  const workbook=await upload.json() as {sheet:string;workbookSaved:boolean;formulasEvaluated:boolean};
  assert.equal(workbook.sheet,'合成样表');assert.equal(workbook.workbookSaved,false);assert.equal(workbook.formulasEvaluated,false);
  const message={channel:'cli',installation:'test',thread:'proof',messageId:randomUUID(),text:'synthetic preview'};
  const first=await call('/v1/tasks',message);assert.equal(first.status,201);
  const {task}=await first.json() as {task:{id:string;approval:{id:string;actionDigest:string;state:string}}};
  const observerPath='/v1/observer/tasks/'+task.id,steeringPath='/v1/tasks/'+task.id+'/steering';
  const provenance='/v1/mock/tasks/'+task.id+'/provenance';
  assert.equal((await call(provenance,undefined,false)).status,401);
  assert.deepEqual(await (await call(provenance)).json(),{v:1,mockOnly:true,source:{channel:'cli',admission:'internal'},
    phases:{approval:'pending',execution:'not-attached',result:'not-recorded'}});
  if(!steeringMode)assert.equal((await call(steeringPath)).status,404);
  else assert.equal((await call(steeringPath,{requestId:randomUUID(),text:'not running'})).status,404);
  assert.equal((await observe(observerPath,'GET',token)).status,401);
  assert.equal((await observe(observerPath+'/cancel','POST')).status,405);
  const observed=(await (await observe(observerPath)).json()) as {task:{id:string;state:string;approval:string};events:unknown[]};
  assert.deepEqual(observed.task,{id:task.id,state:'queued',approval:'pending'});
  assert.doesNotMatch(JSON.stringify(observed),/synthetic preview|actionDigest|externalId/);
  const foreignId=randomUUID(),foreign=new Client({connectionString,connectionTimeoutMillis:2000,statement_timeout:2000});
  await foreign.connect();
  try{
    await foreign.query('SET search_path TO '+schema);
    await foreign.query(`INSERT INTO rundo_tasks(id,tenant,actor,channel,installation,thread,text,driver_id)
      VALUES($1,'different-tenant','different-actor','cli','fixture','foreign','synthetic foreign body','preview-mock')`,[foreignId]);
  }finally{await foreign.end();}
  assert.equal((await observe('/v1/observer/tasks/'+foreignId)).status,404);

  assert.equal(task.approval.state,'pending');
  // Every preview is process-local; the note is bound to the task and exact workbook bytes in PostgreSQL.
  const notesPath='/v1/mock/workbooks/'+task.id;
  const renderWorkbook=(bytes:Buffer,authorized=true)=>fetch(origin+notesPath+'/preview',{
    method:'POST',body:new Uint8Array(bytes),redirect:'error',signal:AbortSignal.timeout(1500),
    headers:{authorization:authorized?'Bearer '+token:'','content-type':'application/octet-stream'},
  });
  const canonical=sampleWorkbook();
  assert.equal((await renderWorkbook(canonical,false)).status,401);
  const extractPreview=async(bytes:Buffer)=>{
    const response=await renderWorkbook(bytes);
    assert.equal(response.status,200);
    const record=await response.json() as {previewId:string;formulasEvaluated:boolean;workbookSaved:boolean};
    assert.match(record.previewId,/^[a-f0-9-]{36}$/);
    assert.equal(record.workbookSaved,false);assert.equal(record.formulasEvaluated,false);
    return record.previewId;
  };
  const initialPreview=await extractPreview(canonical);
  const note={previewId:initialPreview,requestId:randomUUID(),cell:'A1',note:'synthetic private cell note'};
  assert.equal((await call(notesPath+'/notes',{...note,cell:'C1'})).status,400);
  const writes=await Promise.all([call(notesPath+'/notes',note),call(notesPath+'/notes',note)]);
  assert.deepEqual(writes.map(response=>response.status).sort(),[200,201]);
  assert.equal((await call(notesPath+'/notes',{...note,note:'different body'})).status,409);
  assert.deepEqual(await (await call(notesPath+'/notes/read',{previewId:initialPreview})).json(),
    {notes:[{cell:'A1',note:note.note}]});

  const repeat=await call('/v1/tasks',message);
  assert.equal(repeat.status,200);
  assert.equal(((await repeat.json()) as {task:{id:string}}).task.id,task.id);
  const approval=await call('/v1/tasks/'+task.id+'/approval',
    {approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'});
  assert.equal(approval.status,200);
  let originalId:string|undefined;
  for(let i=0;i<100;i++){
    const status=(await (await call('/v1/tasks/'+task.id)).json() as {task:{state:string;externalId:string}}).task;
    if(status.state==='running'){originalId=status.externalId;break;}
    await delay(20);
  }
  assert.ok(originalId,'PostgreSQL Mock execution attached before restart');
  assert.equal((await signedCompletion(task.id,originalId,{callback:true})).status,404);
  if(!steeringMode)assert.equal((await signedCompletion(task.id,originalId)).status,404);
  let releaseSteeringFixture:(()=>Promise<void>)|undefined;
  if(steeringMode){
    const syntheticDb=new Client({connectionString,connectionTimeoutMillis:2000,statement_timeout:3000});
    await syntheticDb.connect();
    const updateClock=async(finishAt:number)=>{
      const result=await syntheticDb.query<{id:string}>(`UPDATE rundo_mock_executions SET finish_at=$3
        WHERE id=$1 AND idempotency_key=$2 AND state='running' RETURNING id`,[originalId,task.id+':start',finishAt]);
      assert.deepEqual(result.rows,[{id:originalId}]);
    };
    try{
      await syntheticDb.query('SET search_path TO '+schema);
      await updateClock(Date.now()+90_000);
      const draft={requestId:randomUUID(),text:'controller fixture, do not execute text'};
      assert.equal((await call(steeringPath,draft,false)).status,401);
      const submitted=await call(steeringPath,draft);assert.equal(submitted.status,202);
      const {id:direction}=await submitted.json() as {id:string};
      assert.deepEqual(await (await call(steeringPath,draft)).json(),{id:direction,duplicate:true});
      assert.equal((await call(steeringPath,{...draft,text:'changed selection'})).status,409);
      let metadata:unknown;
      for(let i=0;i<80;i++){
        metadata=await (await call(steeringPath)).json();
        if(JSON.stringify(metadata).includes('acknowledged'))break;
        await delay(40);
      }
      assert.deepEqual(metadata,{requests:[{id:direction,state:'acknowledged',origin:'operator'}],reviews:[]});
      const proof=await syntheticDb.query<{execution_id:string;count:number}>(`
        SELECT execution_id,count(*)::int AS count FROM rundo_mock_steering_ack WHERE command_id=$1 GROUP BY execution_id
      `,[direction]);
      assert.deepEqual(proof.rows,[{execution_id:originalId,count:1}]);
      assert.deepEqual((await syntheticDb.query<{instruction:string}>('SELECT instruction FROM rundo_mock_steering WHERE id=$1',[direction])).rows,
        [{instruction:''}]);
      assert.doesNotMatch(JSON.stringify(metadata),/controller fixture/);
      // Simulate a lost delivery acknowledgement without touching any real provider.
      const reviewPath=steeringPath+'/review-dismiss';
      await syntheticDb.query('ALTER TABLE rundo_mock_steering_ack ADD CONSTRAINT fixture_ack_unavailable CHECK (false) NOT VALID');
      const uncertain=await call(steeringPath,{requestId:randomUUID(),text:'ambiguous fixture'});
      assert.equal(uncertain.status,202);
      const {id:ambiguousId}=await uncertain.json() as {id:string};
      type Snapshot={requests:Array<{id:string;state:string}>;reviews:Array<{id:string;digest:string}>};
      const getSnapshot=async()=>await (await call(steeringPath)).json() as Snapshot;
      let choice:Snapshot['reviews'][number]|undefined;
      for(let i=0;i<150;i++){
        choice=(await getSnapshot()).reviews.find(item=>item.id===ambiguousId);
        if(choice)break;
        await delay(100);
      }
      assert.ok(choice,'original ambiguous Mock command should become reviewable');
      assert.match(choice.digest,/^[a-f0-9]{64}$/);
      await syntheticDb.query('ALTER TABLE rundo_mock_steering_ack DROP CONSTRAINT fixture_ack_unavailable');
      const followup=await call(steeringPath,{requestId:randomUUID(),text:'followup fixture'});
      assert.equal(followup.status,202);
      const {id:nextId}=await followup.json() as {id:string};
      assert.equal((await getSnapshot()).requests.find(item=>item.id===nextId)?.state,'pending');
      const action={...choice,requestId:randomUUID()};
      assert.equal((await call(reviewPath,action,false)).status,401);
      const wrongDigest=(action.digest[0]==='0'?'1':'0')+action.digest.slice(1);
      assert.equal((await call(reviewPath,{...action,digest:wrongDigest})).status,409);
      const first=await call(reviewPath,action);
      assert.equal(first.status,200);
      assert.deepEqual(await first.json(),{id:ambiguousId,duplicate:false,state:'dismissed'});
      assert.deepEqual(await (await call(reviewPath,action)).json(),{id:ambiguousId,duplicate:true,state:'dismissed'});
      assert.equal((await call(reviewPath,{...action,requestId:randomUUID()})).status,409);
      let snapshot=await getSnapshot();
      for(let i=0;i<80;i++){
        if(snapshot.requests.some(item=>item.id===nextId&&item.state==='acknowledged'))break;
        await delay(40);
        snapshot=await getSnapshot();
      }
      assert.deepEqual(snapshot.requests.map(({id,state})=>[id,state]),[
        [direction,'acknowledged'],[ambiguousId,'dismissed'],[nextId,'acknowledged']]);
      assert.deepEqual(snapshot.reviews,[]);
      assert.doesNotMatch(JSON.stringify(snapshot),/ambiguous fixture|followup fixture/);
      assert.deepEqual((await syntheticDb.query('SELECT command_id,execution_id FROM rundo_mock_steering_ack WHERE command_id=ANY($1::text[])',
        [[ambiguousId,nextId]])).rows,[{command_id:nextId,execution_id:originalId}]);
      assert.deepEqual((await syntheticDb.query('SELECT DISTINCT instruction FROM rundo_mock_steering WHERE id=ANY($1::text[])',
        [[ambiguousId,nextId]])).rows,[{instruction:''}]);

      // A distinct original execution exercises the signed terminal path, leaving the first for recovery.
      const added=await call('/v1/tasks',{...message,messageId:randomUUID(),text:'synthetic completion'});
      assert.equal(added.status,201);
      const candidate=(await added.json() as {task:typeof task}).task;
      assert.equal((await call('/v1/tasks/'+candidate.id+'/approval',{approvalId:candidate.approval.id,
        actionDigest:candidate.approval.actionDigest,decision:'approve'})).status,200);
      const candidateTask='/v1/tasks/'+candidate.id,candidateSteering=candidateTask+'/steering';
      let candidateExecution:string|undefined;
      for(let i=0;i<100;i++){
        const value=(await (await call(candidateTask)).json() as {task:{state:string;externalId:string}}).task;
        if(value.state==='running'){candidateExecution=value.externalId;break;}
        await delay(20);
      }
      assert.ok(candidateExecution);
      assert.equal((await syntheticDb.query(`UPDATE rundo_mock_executions SET finish_at=$3
        WHERE id=$1 AND idempotency_key=$2 AND state='running' RETURNING id`,
        [candidateExecution,candidate.id+':start',Date.now()+90_000])).rows.length,1);
      assert.equal((await signedCompletion(candidate.id,candidateExecution,{wrongDomain:true})).status,401);
      assert.equal((await signedCompletion(candidate.id,candidateExecution,{expired:true})).status,401);
      assert.equal((await signedCompletion(candidate.id,candidateExecution,{authorized:false})).status,401);
      assert.equal((await signedCompletion(candidate.id,originalId)).status,404);
      assert.equal((await signedCompletion(foreignId,candidateExecution)).status,404);
      assert.equal((await signedCompletion(candidate.id,candidateExecution,{seq:2})).status,409);

      await syntheticDb.query('ALTER TABLE rundo_mock_steering_ack ADD CONSTRAINT fixture_ack_unavailable CHECK (false) NOT VALID');
      const startAmbiguous=async(path:string)=>{
        const response=await call(path,{requestId:randomUUID(),text:'synthetic withheld acknowledgement'});
        assert.equal(response.status,202);
        const {id}=await response.json() as {id:string};
        for(let i=0;i<150;i++){
          const state=await (await call(path)).json() as Snapshot;
          const choice=state.reviews.find(item=>item.id===id);
          if(choice)return choice;
          await delay(50);
        }
        throw Error('synthetic completion review did not appear');
      };
      const candidateReview=await startAmbiguous(candidateSteering);
      // This one stays unresolved. An executor's already observed terminal state must still settle after restart.
      const ordinaryReview=await startAmbiguous(steeringPath);
      await syntheticDb.query('ALTER TABLE rundo_mock_steering_ack DROP CONSTRAINT fixture_ack_unavailable');
      const held=await signedCompletion(candidate.id,candidateExecution);
      assert.equal(held.status,202);
      assert.deepEqual(await held.json(),{state:'running',completion:'held',reason:'operator-steering'});
      assert.deepEqual((await syntheticDb.query('SELECT seq FROM rundo_mock_completion_intents WHERE task_id=$1',[candidate.id])).rows,[]);
      assert.deepEqual((await syntheticDb.query("SELECT id FROM rundo_task_receipts WHERE task_id=$1 AND kind='terminal'",[candidate.id])).rows,[]);
      assert.equal((await signedCompletion(task.id,originalId)).status,202);
      const release=(await call(candidateSteering+'/review-dismiss',{...candidateReview,requestId:randomUUID()}));
      assert.equal(release.status,200);
      // An unavailable terminal receipt must roll back the intent and both state transitions.
      await syntheticDb.query("ALTER TABLE rundo_task_receipts ADD CONSTRAINT fixture_terminal_unavailable CHECK (kind<>'terminal') NOT VALID");
      try{
        assert.equal((await signedCompletion(candidate.id,candidateExecution)).status,503);
        assert.deepEqual((await syntheticDb.query('SELECT seq FROM rundo_mock_completion_intents WHERE task_id=$1',[candidate.id])).rows,[]);
        assert.deepEqual((await syntheticDb.query('SELECT state FROM rundo_mock_executions WHERE id=$1',[candidateExecution])).rows,[{state:'running'}]);
        assert.equal((await (await call(candidateTask)).json() as {task:{state:string}}).task.state,'running');
      }finally{await syntheticDb.query('ALTER TABLE rundo_task_receipts DROP CONSTRAINT fixture_terminal_unavailable');}
      const submits=await Promise.all([signedCompletion(candidate.id,candidateExecution),signedCompletion(candidate.id,candidateExecution)]);
      assert.deepEqual(submits.map(r=>r.status),[200,200]);
      const results=await Promise.all(submits.map(r=>r.json() as Promise<{seq:number;state:string;duplicate:boolean}>));
      assert.deepEqual(results.sort((a,b)=>Number(a.duplicate)-Number(b.duplicate)),[
        {seq:1,state:'succeeded',duplicate:false},{seq:1,state:'succeeded',duplicate:true}]);
      assert.deepEqual((await syntheticDb.query("SELECT execution_id FROM rundo_mock_completion_intents WHERE task_id=$1",[candidate.id])).rows,
        [{execution_id:candidateExecution}]);
      assert.deepEqual((await syntheticDb.query("SELECT state FROM rundo_task_receipts WHERE task_id=$1 AND kind='terminal'",[candidate.id])).rows,
        [{state:'succeeded'}]);
      assert.deepEqual((await syntheticDb.query('SELECT command_id FROM rundo_mock_steering_ack WHERE command_id=ANY($1::text[])',
        [[ordinaryReview.id,candidateReview.id]])).rows,[]);
      assert.equal((await signedCompletion(candidate.id,candidateExecution,{seq:2})).status,409);

    }finally{await syntheticDb.end();}
    releaseSteeringFixture=async()=>{
      const release=new Client({connectionString,connectionTimeoutMillis:2000,statement_timeout:2000});
      await release.connect();
      try{
        await release.query('SET search_path TO '+schema);
        await release.query(`UPDATE rundo_mock_executions SET finish_at=$3
          WHERE id=$1 AND idempotency_key=$2 AND state='running'`,[originalId,task.id+':start',Date.now()+1500]);
      }finally{await release.end();}
    };
  }
  const firstArtifact=await call('/v1/tasks/'+task.id+'/artifacts',
    {requestId:randomUUID(),name:'grant.txt',text:'hello'});
  assert.equal(firstArtifact.status,201);
  const grant=(await firstArtifact.json() as {ref:string}).ref;
  const childRequest={requestId:randomUUID(),prompt:'synthetic child',artifactRefs:[grant]};
  const childResponse=await call('/v1/tasks/'+task.id+'/children',childRequest);
  assert.equal(childResponse.status,201);
  const {id:childId}=await childResponse.json() as {id:string};
  assert.equal((await call('/v1/tasks/'+task.id+'/children',childRequest)).status,200);
  assert.equal((await call('/v1/tasks/'+childId+'/lease',{})).status,200);
  assert.equal((await call('/v1/tasks/'+childId+'/inputs',undefined,false)).status,401);
  assert.deepEqual(await (await call('/v1/tasks/'+childId+'/inputs')).json(),{inputs:[{ref:grant,name:'grant.txt',bytes:5}]});
  await releaseSteeringFixture?.();
  await stop();
  child=start();exited=once(child,'exit');
  await ready();
  if(snapshotMode){
    const view=await (await call(snapshots)).json() as {snapshots:Array<{id:string;state:string}>};
    assert.deepEqual(view.snapshots.map(({id,state})=>({id,state})),[{id:snapshotId,state:'scheduled'}]);
  }
  assert.equal((await call(notesPath+'/notes/read',{previewId:initialPreview})).status,404);
  assert.deepEqual(await (await call(notesPath+'/notes/read',{previewId:await extractPreview(sampleWorkbook('different'))})).json(),{notes:[]});
  const refreshedPreview=await extractPreview(canonical);
  assert.deepEqual(await (await call(notesPath+'/notes/read',{previewId:refreshedPreview})).json(),{notes:[{cell:'A1',note:note.note}]});
  assert.equal((await call(notesPath+'/notes',{...note,previewId:refreshedPreview})).status,200);
  let states:string[]=[];
  for(let i=0;i<100;i++){
    const data=await (await call('/v1/tasks/'+task.id+'/trace')).json() as {events:Array<{state:string}>};
    states=data.events.map(e=>e.state);
    if(states.includes('succeeded'))break;
    await delay(30);
  }
  assert.deepEqual(states,['queued','pending','approved','submitting','running','succeeded']);
  const viewed=await (await observe(observerPath+'?after=3')).json() as {
    task:{id:string;state:string;approval:string};events:Array<{seq:number;state:string}>;
  };
  assert.deepEqual(viewed.task,{id:task.id,state:'succeeded',approval:'approved'});
  assert.deepEqual(viewed.events.map(({seq,state})=>[seq,state]),[[4,'submitting'],[5,'running'],[6,'succeeded']]);

  const recovered=(await (await call('/v1/tasks/'+task.id)).json() as {task:{externalId:string}}).task;
  assert.equal(recovered.externalId,originalId);
  assert.deepEqual(await (await call(provenance)).json(),{v:1,mockOnly:true,source:{channel:'cli',admission:'internal'},
    phases:{approval:'approved',execution:'attached',result:'succeeded'}});
  if(steeringMode)assert.equal((await signedCompletion(task.id,originalId)).status,409);
  const stream=await fetch(origin+'/v1/tasks/'+task.id+'/events',{headers:{
    authorization:'Bearer '+token,'Last-Event-ID':'3',
  },signal:AbortSignal.timeout(2000)});
  assert.equal(stream.status,200);
  const events=await stream.text();
  assert.match(events,/id: 4\nevent: task/);
  assert.match(events,/event: terminal/);
  assert.doesNotMatch(events,/id: 3\n|synthetic preview/);
  const tree=await call('/v1/tasks/'+task.id+'/tree');
  assert.deepEqual(await tree.json(),{nodes:[
    {id:task.id,parentId:null,depth:0,state:'succeeded',approvalState:'approved'},
    {id:childId,parentId:task.id,depth:1,state:'cancelled',approvalState:'withdrawn'},
  ]});
  assert.equal((await call('/v1/tasks/'+task.id+'/tree',undefined,false)).status,401);
  const awaited=await call('/v1/tasks/'+task.id+'/await',{ids:[childId],seconds:0});
  assert.deepEqual(await awaited.json(),{tasks:[{id:childId,state:'cancelled'}],complete:true});
  assert.equal((await call('/v1/tasks/'+task.id+'/await',{ids:[task.id],seconds:0})).status,404);
  const childLog=await seedMockChildLog(call),childLogPath='/v1/mock/tasks/'+childLog.childId+'/child-log';
  assert.equal((await call(childLogPath,undefined,false)).status,401);
  const journal=await (await call(childLogPath)).json() as {entries:Array<{seq:number;code:string}>;nextAfter:number};
  assert.ok(journal.entries.some(row=>row.code==='running'));
  assert.equal(journal.entries[0]?.seq,1);
  assert.ok(!JSON.stringify(journal).includes(childLog.marker));
  const resumed=await (await call(childLogPath+'?after=2')).json() as {entries:Array<{seq:number;code:string}>};
  assert.equal(resumed.entries[0]?.seq,3);
  const childProvenance=await (await call('/v1/mock/tasks/'+childLog.childId+'/provenance')).json() as {
    source:unknown;phases:{approval:string;execution:string}};
  assert.deepEqual(childProvenance.source,{channel:'cli',admission:'child'});
  assert.equal(childProvenance.phases.approval,'approved');
  assert.equal(childProvenance.phases.execution,'attached');
  assert.equal((await call(childLogPath+'?after=1e0')).status,400);
  const mcp=(id:string,body:object,session?:string)=>fetch(origin+'/v1/mock/tasks/'+id+'/mcp',{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json',
      ...(session?{'MCP-Session-Id':session}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(3000),
  });
  const hello=await mcp(task.id,{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',
    capabilities:{},clientInfo:{name:'proof',version:'1'}}});
  assert.equal(hello.status,200);
  const session=hello.headers.get('MCP-Session-Id');assert.ok(session);
  assert.equal((await mcp(task.id,{jsonrpc:'2.0',method:'notifications/initialized'},session)).status,202);
  const listTools={jsonrpc:'2.0',id:2,method:'tools/list'};
  const listReply=await (await mcp(task.id,listTools,session)).json() as {result:{tools:Array<{name:string}>}};
  assert.deepEqual(listReply.result.tools.map(x=>x.name),['session_read','session_trace','session_await','session_inputs']);
  assert.equal((await mcp(childId,listTools,session)).status,404);
  const tool=async(name:string,args:object)=>(await mcp(task.id,
    {jsonrpc:'2.0',id:3,method:'tools/call',params:{name,arguments:args}},session)).json() as Promise<{
      result?:{content:Array<{text:string}>};error?:{code:number};
    }>;
  const metadata=await tool('session_read',{});
  assert.match(metadata.result!.content[0].text,new RegExp(childId));
  assert.doesNotMatch(metadata.result!.content[0].text,/synthetic child/);
  assert.equal((await tool('session_trace',{id:randomUUID()})).error?.code,-32004);
  const grants=await tool('session_inputs',{id:childId});
  assert.deepEqual(JSON.parse(grants.result!.content[0].text),{inputs:[{ref:grant,name:'grant.txt',bytes:5}]});
  assert.equal((await tool('session_inputs',{id:task.id})).error?.code,-32004);
  assert.equal((await tool('session_spawn',{parentId:task.id,requestId:randomUUID(),prompt:'must not run'})).error?.code,-32602);
  const view=await call('/__test/console');
  assert.equal(view.status,200);
  assert.match(view.headers.get('Content-Security-Policy')??'',/frame-ancestors 'none'/);
  assert.doesNotMatch(await view.text(),/synthetic preview/);
  const artifactPath='/v1/tasks/'+task.id+'/artifacts';
  const artifact={requestId:randomUUID(),name:'preview.txt',text:'synthetic artifact'};
  const [writeA,writeB]=await Promise.all([call(artifactPath,artifact),call(artifactPath,artifact)]);
  assert.deepEqual([writeA.status,writeB.status].sort(),[200,201]);
  const saved=await writeA.json() as {ref:string};
  assert.equal((await writeB.json() as {ref:string}).ref,saved.ref);
  const ref='/v1/artifacts/'+saved.ref.split('//')[1];
  assert.equal((await call(ref,undefined,false)).status,401);
  assert.equal(await (await call(ref)).text(),'synthetic artifact');
  assert.equal((await call(ref+'/preview',undefined,false)).status,401);
  assert.deepEqual(await (await call(ref+'/preview')).json(),
    {v:1,kind:'artifact_preview',name:'preview.txt',text:'synthetic artifact',truncated:false,originalBytes:18});
  const results=await Promise.all(Array.from({length:8},()=>call(artifactPath,{...artifact,requestId:randomUUID()})));
  assert.equal(results.filter(r=>r.status===201).length,6);
  assert.equal(results.filter(r=>r.status===409).length,2);
  const list=await (await call(artifactPath)).json() as {artifacts:Array<{text?:string}>};
  assert.equal(list.artifacts.length,8);
  assert.ok(list.artifacts.every(item=>item.text===undefined));
  assert.deepEqual(await (await call('/v1/tasks/'+task.id+'/children')).json(),
    {children:[{id:childId,depth:1,state:'cancelled',approvalState:'withdrawn'}]});
  const thread='-1000712345:42:81';
  const telegramPath='/v1/mock/channels/telegram';
  const keyword='/rundo@RundoFixtureBot';
  const chat={id:-1000712345,type:'supergroup'};
  const notification={update_id:23456,message:{message_id:81,chat,message_thread_id:42,
    from:{id:712345,is_bot:false},text:keyword+' synthetic',entities:[{type:'bot_command',offset:0,length:keyword.length}]}};
  const telegramAuth={'x-telegram-bot-api-secret-token':createHmac('sha256',Buffer.from(fixtureSecret,'hex'))
    .update('rundo/fixture/telegram/v1').digest('hex')};
  assert.equal((await call(telegramPath,notification,false,telegramAuth)).status,401);
  assert.equal((await call(telegramPath,notification,true)).status,401);
  const queued=await call(telegramPath,notification,true,telegramAuth);assert.equal(queued.status,201);
  const {id:telegramId}=await queued.json() as {id:string};
  assert.deepEqual(await (await call(telegramPath,notification,true,telegramAuth)).json(),{id:telegramId,duplicate:true});
  assert.equal((await call(telegramPath,{...notification,message:{...notification.message,message_id:82}},true,telegramAuth)).status,409);
  const cards=await call(telegramPath+'/approvals?format=card&thread='+encodeURIComponent(thread));
  const {cards:fixtureCards}=await cards.json() as {cards:Array<{actions:Array<{payload:{
    taskId:string;approvalId:string;actionDigest:string;thread:string;decision:string;
  }}>}>};
  assert.equal(fixtureCards.length,1);
  const approve=fixtureCards[0].actions[0].payload;
  assert.equal(approve.taskId,telegramId);
  const action=telegramPath+'/approvals/decide';
  assert.equal((await call(action,{...approve,thread:'-1000712345:42:80'})).status,404);
  assert.deepEqual(await (await call(action,approve)).json(),{taskId:telegramId,state:'approved'});
  assert.deepEqual(await (await call(action,approve)).json(),{taskId:telegramId,state:'approved'});
  assert.equal((await call(action,{...approve,decision:'reject'})).status,409);
  assert.match(await (await call('/v1/tasks/'+telegramId+'/events')).text(),/event: terminal/);
  const pull=telegramPath+'/receipts?thread='+encodeURIComponent(thread);
  assert.deepEqual(await (await call(pull)).json(),{messages:[{id:telegramId+':terminal',taskId:telegramId,state:'succeeded'}]});
  const ack=telegramPath+'/receipts/ack';
  const replies=await Promise.all(Array.from({length:2},()=>call(ack,{thread,id:telegramId+':terminal'})));
  assert.deepEqual((await Promise.all(replies.map(x=>x.json() as Promise<{duplicate:boolean}>))).map(x=>x.duplicate).sort(),[false,true]);
  assert.deepEqual(await (await call(pull)).json(),{messages:[]});
  await assert.rejects(stat(env.RUNDO_DATA_DIR));
  const slackPath='/v1/mock/channels/slack',stamp=String(Math.floor(Date.now()/1000));
  const signatureKey=createHmac('sha256',Buffer.from(fixtureSecret,'hex')).update('rundo/fixture/slack/v1').digest('hex');
  const sendSlack=(eventId:string,sourceThread:string,text:string,valid=true)=>{
    const envelope={type:'event_callback',team_id:'TFIXTURE',api_app_id:'AFIXTURE',event_id:eventId,
      event:{type:'app_mention',user:'UFIXTURE',channel:'CFIXTURE',ts:stamp+'.000001',thread_ts:sourceThread,text:'<@UBOTFIXTURE> '+text}};
    const signature='v0='+createHmac('sha256',signatureKey).update('v0:'+stamp+':').update(JSON.stringify(envelope)).digest('hex');
    return call(slackPath,envelope,true,{'x-slack-request-timestamp':stamp,'x-slack-signature':valid?signature:'invalid'});
  };
  const fixtureThread=stamp+'.000001',otherThread=stamp+'.000002';
  const messageId=()=>randomUUID().replaceAll('-','');
  const stopWork=await sendSlack(messageId(),fixtureThread,'queued synthetic fixture');
  assert.equal(stopWork.status,201);
  const {id:stopTask}=await stopWork.json() as {id:string};
  const command='/stop '+stopTask,controlId=messageId();
  assert.equal((await sendSlack(controlId,fixtureThread,command,false)).status,401);
  assert.equal((await sendSlack(controlId,otherThread,command)).status,404);
  const control=await sendSlack(controlId,fixtureThread,command);
  assert.equal(control.status,200);
  assert.deepEqual(await control.json(),{action:'stop',taskId:stopTask,state:'cancelled',duplicate:false});
  await stop();
  child=start();exited=once(child,'exit');
  await ready();
  assert.deepEqual(await (await sendSlack(controlId,fixtureThread,command)).json(),
    {action:'stop',taskId:stopTask,state:'cancelled',duplicate:true});
  assert.equal((await sendSlack(controlId,fixtureThread,'already used')).status,409);
  const stoppedRecord=(await (await call('/v1/tasks/'+stopTask)).json() as {task:{approval:{state:string}}}).task;
  assert.equal(stoppedRecord.approval.state,'withdrawn');
  const gitActor={id:72001,login:'rundo-fixture-operator',type:'User'};
  const gitEvent={action:'created',installation:{id:73001},repository:{id:71001,full_name:'rundo-fixture/example-repo',private:true},
    sender:gitActor,issue:{id:74041,number:41,state:'open'},comment:{id:75001,body:'/rundo private fixture',user:gitActor}};
  const gitKey=createHmac('sha256',Buffer.from(fixtureSecret,'hex')).update('rundo/fixture/github/v1').digest('hex');
  const gitHeader={'x-github-event':'issue_comment','x-github-delivery':randomUUID(),'x-hub-signature-256':'sha256='+
    createHmac('sha256',gitKey).update(JSON.stringify(gitEvent)).digest('hex')};
  const gitPath='/v1/mock/channels/github';
  const gitResponse=await call(gitPath,gitEvent,true,gitHeader);
  assert.equal(gitResponse.status,201);
  const {id:gitId}=await gitResponse.json() as {id:string};
  assert.deepEqual(await (await call(gitPath,gitEvent,true,{...gitHeader,'x-github-delivery':randomUUID()})).json(),
    {id:gitId,duplicate:true});
  const gitCards=await call(gitPath+'/approvals?format=card&thread=github-71001:41');
  assert.equal(gitCards.status,200);
  const cardText=await gitCards.text();
  assert.match(cardText,new RegExp(gitId));
  assert.doesNotMatch(cardText,/private fixture|rundo-fixture-operator/);
  const stopGit={...gitEvent,comment:{...gitEvent.comment,id:75002,body:'/rundo-stop '+gitId}};
  const stopGitHeaders={...gitHeader,'x-github-delivery':randomUUID(),'x-hub-signature-256':'sha256='+
    createHmac('sha256',gitKey).update(JSON.stringify(stopGit)).digest('hex')};
  assert.deepEqual(await (await call(gitPath,stopGit,true,stopGitHeaders)).json(),
    {action:'stop',taskId:gitId,state:'cancelled',duplicate:false});
  assert.deepEqual(await (await call(gitPath,stopGit,true,stopGitHeaders)).json(),
    {action:'stop',taskId:gitId,state:'cancelled',duplicate:true});
  const gitStopped=await (await call('/v1/tasks/'+gitId)).json() as {task:{approval:{state:string}}};
  assert.equal(gitStopped.task.approval.state,'withdrawn');
  const webInput={channel:'web',installation:'preview',thread:'web-console',messageId:randomUUID(),text:'hidden Web fixture'};
  const webMutation=await call('/v1/tasks',webInput);
  assert.equal(webMutation.status,201);
  const webTask=await webMutation.json() as {task:{id:string}};
  const webHistory=await call('/v1/web/tasks');
  assert.equal(webHistory.status,200);
  const historyText=await webHistory.text();
  assert.match(historyText,new RegExp(webTask.task.id));
  assert.doesNotMatch(historyText,/hidden Web fixture/);
  if(abrupt){
    const abruptEvent={...gitEvent,issue:{id:74042,number:42,state:'open'},
      comment:{...gitEvent.comment,id:75003,body:'/rundo synthetic crash proof'}};
    const headers={'x-github-event':'issue_comment','x-github-delivery':randomUUID(),'x-hub-signature-256':'sha256='+
      createHmac('sha256',gitKey).update(JSON.stringify(abruptEvent)).digest('hex')};
    const admitted=await call(gitPath,abruptEvent,true,headers);
    assert.equal(admitted.status,201);
    const {id}=await admitted.json() as {id:string};
    const statusPath='/v1/tasks/'+id,observedPath='/v1/observer/tasks/'+id;
    const inspect=async()=>((await (await call(statusPath)).json()) as {
      task:{id:string;state:string;externalId:string|null;approval:{id:string;actionDigest:string}};
    }).task;
    const queued=await inspect();
    const gate={approvalId:queued.approval.id,actionDigest:queued.approval.actionDigest,decision:'approve'};
    assert.equal((await call(statusPath+'/approval',gate)).status,200);
    const fixtureDb=new Client({connectionString,connectionTimeoutMillis:2000,statement_timeout:3000});
    await fixtureDb.connect();
    try{
      await fixtureDb.query('SET search_path TO '+schema);
      let running=await inspect();
      for(let attempt=0;attempt<100&&running.state!=='running';attempt++){
        await delay(20);running=await inspect();
      }
      assert.equal(running.state,'running');
      assert.ok(running.externalId);
      const executionKey=id+':start',executionId=running.externalId;
      // Freeze only the synthetic Mock finish deadline to prevent load from deciding when it settles.
      const {rows:frozen}=await fixtureDb.query<{id:string}>(`UPDATE rundo_mock_executions SET finish_at=$3
        WHERE idempotency_key=$1 AND id=$2 AND state='running' RETURNING id`,[executionKey,executionId,Date.now()+90_000]);
      assert.deepEqual(frozen,[{id:executionId}]);
      const locked=async()=>Boolean((await fixtureDb.query<{held:boolean}>(`
        SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype='advisory' AND granted AND objsubid=2
          AND classid=2015127887::oid AND objid=(hashtext($1)::bigint & 4294967295)::oid) AS held
      `,[schema])).rows[0]?.held);
      assert.equal(await locked(),true);
      await assert.rejects(exec(process.execPath,[entry,'up','--local'],{
        env:{...env,PORT:String(await availablePort())},timeout:6000,
      }),error=>/已有实例占用 schema/.test(String((error as {stderr?:unknown}).stderr)));

      const old=child;
      assert.ok(old.pid&&old.pid>1&&old.spawnfile===process.execPath&&old.exitCode===null&&old.signalCode===null);
      assert.deepEqual(old.spawnargs.slice(1),[entry,'up','--local']);
      assert.equal(old.kill('SIGKILL'),true);
      assert.deepEqual(await exited,[null,'SIGKILL']);
      for(let i=0;i<80&&await locked();i++)await delay(25);
      assert.equal(await locked(),false);
      await assert.rejects(call('/health'));
      const heldView=await (await observe(observedPath)).json() as {task:{id:string;state:string};events:Array<{state:string}>};
      assert.equal(heldView.task.id,id);assert.equal(heldView.task.state,'running');
      assert.ok(!heldView.events.some(row=>['succeeded','cancelled','failed'].includes(row.state)));

      child=start();exited=once(child,'exit');
      await ready();
      assert.equal(await locked(),true);
      const resumed=await inspect();
      assert.equal(resumed.externalId,executionId);
      assert.equal(resumed.state,'running');
      assert.deepEqual(await (await call(gitPath,abruptEvent,true,headers)).json(),{id,duplicate:true});
      // Release the controlled Mock deadline. The restarted writer, not this statement, settles the task.
      const {rows:released}=await fixtureDb.query<{id:string}>(`UPDATE rundo_mock_executions SET finish_at=$3
        WHERE idempotency_key=$1 AND id=$2 AND state='running' RETURNING id`,[executionKey,executionId,Date.now()-1]);
      assert.deepEqual(released,[{id:executionId}]);
      let finished=await inspect();
      for(let attempt=0;attempt<80&&finished.state!=='succeeded';attempt++){
        await delay(40);finished=await inspect();
      }
      assert.equal(finished.state,'succeeded');assert.equal(finished.externalId,executionId);
      const history=await (await observe(observedPath)).json() as {events:Array<{state:string}>};
      assert.deepEqual(history.events.map(row=>row.state),['queued','pending','approved','submitting','running','succeeded']);
      const {rows:executions}=await fixtureDb.query<{id:string}>('SELECT id FROM rundo_mock_executions WHERE idempotency_key=$1',[executionKey]);
      assert.deepEqual(executions,[{id:executionId}]);
      const receipts=(await (await call(gitPath+'/receipts?thread=github-71001:42')).json()) as {messages:unknown[]};
      assert.deepEqual(receipts.messages,[{id:id+':terminal',taskId:id,state:'succeeded'}]);
      console.log('PostgreSQL 独立写入异常退出验收通过：单写锁释放后手动接续；只读观察持续在线，原执行及原议题终态回执均只有一份。');
    }finally{await fixtureDb.end();}
  }
  if(steeringMode)console.log('PostgreSQL 显式 Mock 转向和人工复核已通过：同一执行继续接收新指令，旧指令未重发；签名完成申请只在人工复核解除后提交，实际终态照常对账。');
  console.log('PostgreSQL '+engineVersion+' 可选预览通过：回环启动、同 schema 写入排他和只读观察并行、接单去重、审批、重启恢复原 Mock 执行、子任务取消、只读 MCP、合成渠道回执、GitHub 合成评论与原议题停止、其他签名停止重启重放、私有产物与 XLSX 批注并发、重启后按原文件重读批注，以及拒绝静默回退。');
}finally{
  try{
    if(observer&&observerExited){
      if(observer.exitCode===null&&observer.signalCode===null)observer.kill('SIGTERM');
      const guard=setTimeout(()=>observer?.kill('SIGKILL'),3000);
      try{await observerExited;}finally{clearTimeout(guard);}
    }
    await stop();
  }finally{await rm(work,{recursive:true,force:true});}
}
