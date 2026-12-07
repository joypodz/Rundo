import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const password=process.env.RUNDO_PG_PROOF_PASSWORD,pgPort=Number(process.env.RUNDO_PG_PROOF_PORT);
if(!password||!Number.isSafeInteger(pgPort)||pgPort<1025||pgPort>65535)throw Error('请先启动独立回环测试库');
async function availablePort(){
  const holder=createServer().listen(0,'127.0.0.1');
  await once(holder,'listening');
  const port=(holder.address() as {port:number}).port;
  await new Promise<void>(resolve=>holder.close(()=>resolve()));
  return port;
}
const root=fileURLToPath(new URL('../',import.meta.url)),entry=join(root,'scripts','rundo.ts');
const work=await mkdtemp(join(tmpdir(),'rundo-pg-preview-proof-'));
const port=await availablePort(),origin='http://127.0.0.1:'+port;
const schema='rundo_proof_'+randomBytes(10).toString('hex'),token=randomBytes(32).toString('hex');
const env={...process.env,PORT:String(port),RUNDO_STORAGE_BACKEND:'postgres',RUNDO_POSTGRES_SCHEMA:schema,
  RUNDO_POSTGRES_URL:'postgresql://rundo_proof:'+encodeURIComponent(password)+'@127.0.0.1:'+pgPort+'/postgres',
  RUNDO_PREVIEW_TOKEN:token,RUNDO_DATA_DIR:join(work,'unused'),RUNDO_PREVIEW_APPROVAL:'1'};
const start=()=>spawn(process.execPath,[entry,'up','--local'],{cwd:root,env,stdio:'ignore'});
let child=start(),exited=once(child,'exit');
async function stop(){
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
  const guard=setTimeout(()=>child.kill('SIGKILL'),3000);
  try{await exited;}finally{clearTimeout(guard);}
}
const exec=promisify(execFile);
const call=async(path:string,data?:unknown,authorized=true)=>{
  return fetch(origin+path,{method:data===undefined?'GET':'POST',body:data===undefined?undefined:JSON.stringify(data),
    headers:{authorization:authorized?'Bearer '+token:'','content-type':'application/json'},signal:AbortSignal.timeout(3000)});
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
  const message={channel:'cli',installation:'test',thread:'proof',messageId:randomUUID(),text:'synthetic preview'};
  const first=await call('/v1/tasks',message);assert.equal(first.status,201);
  const {task}=await first.json() as {task:{id:string;approval:{id:string;actionDigest:string;state:string}}};
  assert.equal(task.approval.state,'pending');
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
  await stop();
  child=start();exited=once(child,'exit');
  await ready();
  let states:string[]=[];
  for(let i=0;i<100;i++){
    const data=await (await call('/v1/tasks/'+task.id+'/trace')).json() as {events:Array<{state:string}>};
    states=data.events.map(e=>e.state);
    if(states.includes('succeeded'))break;
    await delay(30);
  }
  assert.deepEqual(states,['queued','pending','approved','submitting','running','succeeded']);
  const recovered=(await (await call('/v1/tasks/'+task.id)).json() as {task:{externalId:string}}).task;
  assert.equal(recovered.externalId,originalId);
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
  const view=await call('/console');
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
  const results=await Promise.all(Array.from({length:8},()=>call(artifactPath,{...artifact,requestId:randomUUID()})));
  assert.equal(results.filter(r=>r.status===201).length,6);
  assert.equal(results.filter(r=>r.status===409).length,2);
  const list=await (await call(artifactPath)).json() as {artifacts:Array<{text?:string}>};
  assert.equal(list.artifacts.length,8);
  assert.ok(list.artifacts.every(item=>item.text===undefined));
  assert.deepEqual(await (await call('/v1/tasks/'+task.id+'/children')).json(),
    {children:[{id:childId,depth:1,state:'cancelled',approvalState:'withdrawn'}]});
  await assert.rejects(stat(env.RUNDO_DATA_DIR));
  console.log('PostgreSQL 可选预览通过：回环启动、同 schema 排他、接单去重、审批、重启恢复原 Mock 执行、子任务取消、私有产物并发和拒绝静默回退。');
}finally{
  try{await stop();}finally{await rm(work,{recursive:true,force:true});}
}
