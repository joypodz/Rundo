import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes,randomUUID,createHmac} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const localEntry=fileURLToPath(new URL('./rundo.ts',import.meta.url));
const data=await mkdtemp(tmpdir()+'/rundo-smoke-');
const reservation=createServer().listen(0,'127.0.0.1');
await once(reservation,'listening');
const port=(reservation.address() as {port:number}).port;
await new Promise<void>(resolve=>reservation.close(()=>resolve()));
const origin='http://127.0.0.1:'+port;
const token=randomBytes(32).toString('hex'),channelSecret=randomBytes(32).toString('hex');
const env={...process.env,PORT:String(port),RUNDO_DATA_DIR:data,
  RUNDO_PREVIEW_TOKEN:token,RUNDO_MOCK_CHANNEL_SECRET:channelSecret,RUNDO_PREVIEW_APPROVAL:'0',RUNDO_STORAGE_BACKEND:'sqlite',RUNDO_MOCK_MCP_WRITE:'1'};
let proc:ReturnType<typeof spawn>|undefined;

async function start(){
  proc=spawn(process.execPath,[localEntry,'up','--local'],{cwd:root,env,stdio:'ignore'});
  for(let i=0;i<100;i++){
    if(proc.exitCode!==null)throw new Error('本地预览启动失败');
    const ready=await fetch(origin+'/health',{signal:AbortSignal.timeout(500)}).then(r=>r.ok).catch(()=>false);
    if(ready)return;
    await delay(40);
  }
  throw new Error('本地预览启动超时');
}
async function stop(){
  if(proc&&proc.exitCode===null&&proc.signalCode===null){
    const stopped=once(proc,'exit');
    proc.kill('SIGTERM');
    const force=setTimeout(()=>proc?.kill('SIGKILL'),2000);
    try{await stopped;}finally{clearTimeout(force);}
  }
  proc=undefined;
}
async function get(path:string){
  return fetch(origin+path,{headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(3000),redirect:'error'});
}
async function post(path:string,payload:object,headers:Record<string,string>={}){
  return fetch(origin+path,{method:'POST',body:JSON.stringify(payload),signal:AbortSignal.timeout(3000),redirect:'error',
    headers:{authorization:'Bearer '+token,'content-type':'application/json',...headers}});
}
const device='/v1/mock/devices',channel='/v1/mock/channel';
try{
  await start();
  const res=await get('/v1/mock/capabilities');
  assert.equal(res.status,200);
  const capabilities=await res.json() as {realProviders:boolean;local:{pairing:boolean}};
  assert.equal(capabilities.realProviders,false);
  assert.equal(capabilities.local.pairing,true);
  const preview=await post('/v1/mock/route',{execution:'hosted',requires:['recovery']});
  assert.deepEqual(await preview.json(),{v:1,plan:{agentId:'preview-mock',execution:'hosted'},dispatched:false});
  assert.equal((await post('/v1/mock/route',{execution:'local'})).status,404);
  const pairing=await post('/v1/mock/pair',{v:1,nodeId:'smoke-device',op:'issue'});
  assert.equal(pairing.status,200);
  const {challengeId,code}=await pairing.json() as {challengeId:string;code:string};
  const base={v:1,nodeId:'smoke-device'};
  const opened=await post(device,{...base,op:'register',requestId:randomUUID()});
  assert.equal(opened.status,200);
  const {leaseId}=await opened.json() as {leaseId:string};
  const frame={...base,leaseId,op:'status',seq:1,state:'busy'};
  assert.deepEqual(await (await post(device,frame)).json(),{v:1,ack:1,duplicate:false});
  await stop();
  await start();
  const redeem={...base,op:'redeem',challengeId,code};
  assert.equal((await post('/v1/mock/pair',redeem)).status,200);
  assert.equal((await post('/v1/mock/pair',redeem)).status,409);
  assert.deepEqual(await (await post(device,frame)).json(),{v:1,ack:1,duplicate:true});
  assert.deepEqual(await (await post(device,{...base,leaseId,op:'resume',after:0})).json(),
    {v:1,nextAfter:1,events:[{seq:1,state:'busy'}]});

  const message={sender:'mock-sender',id:randomUUID(),thread:'smoke',text:'synthetic loopback task'};
  const timestamp=String(Date.now());
  const sig='v1='+createHmac('sha256',Buffer.from(channelSecret,'hex'))
    .update('rundo/mock-channel/v1\n'+timestamp+'\n').update(JSON.stringify(message)).digest('hex');
  const headers={'x-rundo-timestamp':timestamp,'x-rundo-signature':sig};
  const first=await post(channel,message,headers);
  assert.equal(first.status,201);
  const {id}=await first.json() as {id:string};
  assert.deepEqual(await (await post(channel,message,headers)).json(),{id,duplicate:true});
  let receipt:string|undefined;
  for(let i=0;i<120;i++){
    const {messages}=await (await get(channel+'/receipts?thread=smoke')).json() as {messages:Array<{id:string,state:string}>};
    if(messages.length){assert.equal(messages[0].state,'succeeded');receipt=messages[0].id;break;}
    await delay(30);
  }
  assert.equal(receipt,id+':terminal');
  const ack={thread:'smoke',id:receipt};
  assert.deepEqual(await (await post(channel+'/receipts/ack',ack)).json(),{id:receipt,duplicate:false});
  assert.deepEqual(await (await post(channel+'/receipts/ack',ack)).json(),{id:receipt,duplicate:true});
  const tree=await get('/v1/tasks/'+id+'/tree');
  assert.equal(tree.status,200);
  assert.doesNotMatch(await tree.text(),/synthetic loopback task/);
  const probe=await post('/v1/tasks',{channel:'cli',installation:'smoke',thread:'local',messageId:randomUUID(),text:'fixture'});
  assert.equal(probe.status,201);
  const {task}=await probe.json() as {task:{id:string}};
  const steering='/v1/tasks/'+task.id+'/steering';
  let steerId:string|undefined;
  for(let i=0;i<50;i++){
    const status=await (await get('/v1/tasks/'+task.id)).json() as {task:{state:string}};
    if(status.task.state==='running'){
      const steered=await post(steering,{requestId:randomUUID(),text:'synthetic steering fixture'});
      assert.equal(steered.status,202);
      steerId=(await steered.json() as {id:string}).id;
      break;
    }
    await delay(20);
  }
  assert.ok(steerId);
  let delivered=false;
  for(let i=0;i<50;i++){
    const result=await (await get(steering)).json() as {requests:Array<{id:string,state:string}>};
    if(result.requests.some(item=>item.id===steerId&&item.state==='acknowledged')){delivered=true;break;}
    await delay(20);
  }
  assert.equal(delivered,true);
  const artifact=await post('/v1/tasks/'+task.id+'/artifacts',{requestId:randomUUID(),name:'sample.txt',text:'sanitized sample'});
  assert.equal(artifact.status,201);
  const {ref}=await artifact.json() as {ref:string};
  const file=await get('/v1/artifacts/'+ref.slice('artifact://'.length));
  assert.match(file.headers.get('Content-Disposition')??'',/^attachment;/);
  assert.equal(await file.text(),'sanitized sample');
  const mcp='/v1/mock/tasks/'+task.id+'/mcp';
  const hello=await post(mcp,{jsonrpc:'2.0',id:1,method:'initialize',params:{
    protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'smoke',version:'1'},
  }});
  assert.equal(hello.status,200);
  const session=hello.headers.get('MCP-Session-Id');assert.ok(session);
  const bound={'MCP-Session-Id':session};
  assert.equal((await post(mcp,{jsonrpc:'2.0',method:'notifications/initialized'},bound)).status,202);
  const tools=await (await post(mcp,{jsonrpc:'2.0',id:2,method:'tools/list'},bound)).json() as
    {result:{tools:Array<{name:string}>}};
  assert.ok(tools.result.tools.some(tool=>tool.name==='session_trace'));
  const resumed=await fetch(origin+'/v1/tasks/'+task.id+'/events',{
    headers:{authorization:'Bearer '+token,'Last-Event-ID':'2'},signal:AbortSignal.timeout(3000),
  });
  assert.equal(resumed.status,200);
  const stream=await resumed.text();
  assert.match(stream,/event: terminal/);
  assert.doesNotMatch(stream,/id: 1\n|id: 2\n|sanitized sample/);
  const childRoot=(await (await post('/v1/tasks',{channel:'cli',installation:'smoke',thread:'local',
    messageId:randomUUID(),text:'synthetic child fixture'})).json() as {task:{id:string}}).task.id;
  const transfer=await post('/v1/tasks/'+childRoot+'/artifacts',{
    requestId:randomUUID(),name:'input.txt',text:'controlled input',
  });
  assert.equal(transfer.status,201);
  const {ref:transferRef}=await transfer.json() as {ref:string};
  const rootPath='/v1/tasks/'+childRoot;
  const toolPath='/v1/mock/tasks/'+childRoot+'/mcp';
  const open=await post(toolPath,{jsonrpc:'2.0',id:1,method:'initialize',params:{
    protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'smoke',version:'1'},
  }});
  const key=open.headers.get('MCP-Session-Id');assert.ok(key);
  const info={'MCP-Session-Id':key};
  assert.equal((await post(toolPath,{jsonrpc:'2.0',method:'notifications/initialized'},info)).status,202);
  let running=false;
  for(let i=0;i<50;i++){
    const detail=await (await get(rootPath)).json() as {task:{state:string}};
    if(detail.task.state==='running'){running=true;break;}
    await delay(20);
  }
  assert.ok(running);
  const callTool=async(name:string,args:object)=>{
    const response=await post(toolPath,{jsonrpc:'2.0',id:2,method:'tools/call',params:{name,arguments:args}},info);
    return response.json() as Promise<{error?:{code:number};result?:{content:Array<{text:string}>}}>;
  };
  const childResult=await callTool('session_spawn',{parentId:childRoot,requestId:randomUUID(),prompt:'Mock child',artifactRefs:[transferRef]});
  const {childId}=JSON.parse(childResult.result!.content[0].text) as {childId:string};
  const check=await (await get('/v1/tasks/'+childId)).json() as {task:{approval:{state:string}}};
  const inputRefs=await (await get('/v1/tasks/'+childId+'/inputs')).json() as {inputs:Array<{ref:string;text?:string}>};
  assert.equal(inputRefs.inputs[0].ref,transferRef);
  assert.equal(inputRefs.inputs[0].text,undefined);
  assert.equal(check.task.approval.state,'pending');
  assert.equal((await callTool('session_close',{id:childRoot})).error?.code,-32004);
  const stopped=await callTool('session_close',{id:childId});
  assert.equal(JSON.parse(stopped.result!.content[0].text).state,'cancelled');
  assert.equal((await get('/console')).status,200);
  const rejected=await fetch(origin+'/console',{headers:{origin:'http://outside.invalid'}});
  assert.equal(rejected.status,403);

  console.log('Rundo 回环验收通过：模拟配对、重启续传、签名接单、原线程回执、只读任务树、模拟转向、文本产物、状态续流、MCP 工具桥和控制台。仅使用 Mock。');
}catch(error){
  console.error(error instanceof Error?error.message:'Rundo 回环验收失败');
  process.exitCode=1;
}finally{
  await stop();await rm(data,{recursive:true,force:true});
}
