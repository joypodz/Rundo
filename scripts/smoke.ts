import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {randomBytes,randomUUID,createHmac,createHash,createCipheriv} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import WebSocket from 'ws';
import {promisify} from 'node:util';

const root=fileURLToPath(new URL('../',import.meta.url));
const localEntry=fileURLToPath(new URL('../tests/helpers/rundo-preview-cli.ts',import.meta.url));
const data=await mkdtemp(tmpdir()+'/rundo-smoke-');
const reservation=createServer().listen(0,'127.0.0.1');
await once(reservation,'listening');
const port=(reservation.address() as {port:number}).port;
await new Promise<void>(resolve=>reservation.close(()=>resolve()));
const origin='http://127.0.0.1:'+port;
const token=randomBytes(32).toString('hex'),channelSecret=randomBytes(32).toString('hex'),agentSecret=randomBytes(32).toString('hex');
const env={...process.env,PORT:String(port),RUNDO_DATA_DIR:data,
  RUNDO_PREVIEW_TOKEN:token,RUNDO_MOCK_CHANNEL_SECRET:channelSecret,RUNDO_PREVIEW_APPROVAL:'0',RUNDO_STORAGE_BACKEND:'sqlite',RUNDO_MOCK_MCP_WRITE:'1',RUNDO_MOCK_DEVICE_WS:'1',RUNDO_MOCK_REQUIRE_PAIRING:'1',RUNDO_MOCK_SCHEDULES:'1',RUNDO_MOCK_IM_FRAGMENTS:'1',RUNDO_MOCK_HOSTED:'1',RUNDO_MOCK_HOSTED_CREDENTIALS:'1',RUNDO_MOCK_AGENT_SECRET:agentSecret};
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
async function probeDeviceSocket(payload:object,...more:object[]){
  const client=new WebSocket('ws://127.0.0.1:'+port+device+'/ws',{
    headers:{authorization:'Bearer '+token},handshakeTimeout:2000,
  });
  const timeout=setTimeout(()=>client.terminate(),3000);
  try{
    await once(client,'open');
    const results=[];
    for(const frame of [payload,...more]){
      const round=new AbortController();
      try{
        const next=Promise.race([
          once(client,'message',{signal:round.signal}).then(([body])=>JSON.parse(String(body))),
          once(client,'close',{signal:round.signal}).then(()=>{throw new Error('设备 WebSocket 提前断开');}),
        ]);
        client.send(JSON.stringify(frame));
        results.push(await next);
      }finally{round.abort();}
    }
    return more.length?results:results[0];
  }finally{clearTimeout(timeout);client.terminate();}
}
try{
  await start();
  for(const oldPath of ['/web','/console'])assert.equal((await get(oldPath)).status,404);
  const web=await get('/__test/workspace');
  assert.equal(web.status,200);
  const webHtml=await web.text();
  assert.match(webHtml,/Web Channel/);
  const built=process.env.RUNDO_WEB_ASSETS==='built';
  const script=await get('/web.js'),inbox=await get('/web-inbox.js'),theme=await get('/web-theme.css');
  assert.equal(script.status,200);
  assert.equal(inbox.status,built?200:404);
  assert.equal(theme.status,built?200:404);
  if(built){
    assert.match(webHtml,/<script src="\/web-inbox.js" defer><\/script><script src="\/web.js" defer>/);
    assert.match(await script.text(),/rundoInboxView\.mount\(inboxElement\)/);
    assert.match(inbox.headers.get('content-type')??'',/^text\/javascript/);
    assert.equal(inbox.headers.get('cache-control'),'no-store');
    assert.match(await inbox.text(),/rundoInboxView/);
    assert.match(webHtml,/href="\/web-theme.css"/);
    assert.match(theme.headers.get('content-type')??'',/^text\/css/);
    assert.equal(theme.headers.get('cache-control'),'no-store');
    assert.match(await theme.text(),/\.rundo-web-built\s+\.rundo-action/);
  }else assert.doesNotMatch(webHtml,/web-inbox\.js/);
  const webCreated=await post('/v1/tasks',{channel:'web',installation:'preview',thread:'web-console',
    messageId:randomUUID(),text:'private Web smoke text'});
  assert.equal(webCreated.status,201);
  const webTask=(await webCreated.json() as {task:{id:string}}).task.id;
  const res=await get('/v1/mock/capabilities');
  assert.equal(res.status,200);
  const capabilities=await res.json() as {realProviders:boolean;local:{pairing:boolean;deviceWebSocket:boolean;pairedDevicesRequired:boolean}};
  assert.equal(capabilities.realProviders,false);
  assert.equal(capabilities.local.pairing,true);
  assert.equal(capabilities.local.deviceWebSocket,true);
  assert.equal(capabilities.local.pairedDevicesRequired,true);
  const scheduleCli=promisify(execFile);
  const scheduled=await scheduleCli(process.execPath,[localEntry,'schedule','mock','add',randomUUID(),'5','1','--',
    'synthetic scheduled status'],{cwd:root,env,timeout:5000});
  const scheduleId=(JSON.parse(scheduled.stdout) as {schedule:{id:string}}).schedule.id;
  const preview=await post('/v1/mock/route',{execution:'hosted',requires:['recovery']});
  assert.deepEqual(await preview.json(),{v:1,plan:{agentId:'preview-mock',execution:'hosted'},dispatched:false});
  assert.equal((await post('/v1/mock/route',{execution:'local'})).status,404);
  const fixtureTime=String(Math.floor(Date.now()/1000));
  const derive=(label:string)=>createHmac('sha256',Buffer.from(channelSecret,'hex')).update('rundo/fixture/'+label+'/v1').digest('hex');
  const slack={type:'event_callback',team_id:'TFIXTURE',api_app_id:'AFIXTURE',event_id:'Ev'+randomBytes(10).toString('hex'),
    event:{type:'app_mention',user:'UFIXTURE',channel:'CFIXTURE',ts:fixtureTime+'.000002',thread_ts:fixtureTime+'.000001',
      text:'<@UBOTFIXTURE> fixture protocol'}};
  const slackSig='v0='+createHmac('sha256',derive('slack'))
    .update('v0:'+fixtureTime+':').update(JSON.stringify(slack)).digest('hex');
  const slackHeaders={'x-slack-request-timestamp':fixtureTime,'x-slack-signature':slackSig};
  const slackResult=await post('/v1/mock/channels/slack',slack,slackHeaders);
  assert.equal(slackResult.status,201);
  const slackId=(await slackResult.json() as {id:string}).id;
  assert.deepEqual(await (await post('/v1/mock/channels/slack',slack,slackHeaders)).json(),{id:slackId,duplicate:true});
  assert.equal((await post('/v1/mock/channels/slack',{...slack,event_id:'tampered'},slackHeaders)).status,401);

  const feishuPayload={schema:'2.0',header:{event_id:randomUUID(),event_type:'im.message.receive_v1',app_id:'cli_fixture',
    tenant_key:'tenant_fixture',token:derive('feishu-token')},event:{
      sender:{sender_type:'user',sender_id:{open_id:'ou_fixture'}},
      message:{message_id:'om_msg',chat_id:'oc_fixture',chat_type:'group',root_id:'om_root',message_type:'text',
        content:JSON.stringify({text:'@_user_1 fixture'}),mentions:[{id:{open_id:'ou_bot_fixture'},key:'@_user_1'}]},
    }};
  const feishuKey=derive('feishu'),iv=randomBytes(16);
  const cipher=createCipheriv('aes-256-cbc',createHash('sha256').update(feishuKey).digest(),iv);
  const encrypted={encrypt:Buffer.concat([iv,cipher.update(JSON.stringify(feishuPayload)),cipher.final()]).toString('base64')};
  const nonce='fixture-123';
  const feishuSig=createHash('sha256').update(fixtureTime+nonce+feishuKey).update(JSON.stringify(encrypted)).digest('hex');
  const feishuHeaders={'x-lark-request-timestamp':fixtureTime,'x-lark-request-nonce':nonce,'x-lark-signature':feishuSig};
  const feishuResult=await post('/v1/mock/channels/feishu',encrypted,feishuHeaders);
  assert.equal(feishuResult.status,201);
  const feishuId=(await feishuResult.json() as {id:string}).id;
  const feishuTask=await (await get('/v1/tasks/'+feishuId)).json() as {task:{thread:string}};
  assert.equal(feishuTask.task.thread,'oc_fixture:om_root');
  const telegramChat={id:-1000712345,type:'supergroup'};
  const telegramCommand='/rundo@RundoFixtureBot';
  const telegram={update_id:Math.floor(Date.now()/1000),message:{message_id:94,chat:telegramChat,
    from:{id:712345,is_bot:false},message_thread_id:42,text:telegramCommand+' fixture',
    entities:[{type:'bot_command',offset:0,length:telegramCommand.length}],
    reply_to_message:{message_id:86,chat:telegramChat,message_thread_id:42}}};
  const telegramHeaders={'x-telegram-bot-api-secret-token':derive('telegram')};
  const telegramPath='/v1/mock/channels/telegram';
  assert.equal((await post(telegramPath,telegram)).status,401);
  const telegramResult=await post(telegramPath,telegram,telegramHeaders);
  assert.equal(telegramResult.status,201);
  const telegramId=(await telegramResult.json() as {id:string}).id;
  assert.deepEqual(await (await post(telegramPath,telegram,telegramHeaders)).json(),{id:telegramId,duplicate:true});
  const fixtureGitHubActor={id:72001,login:'rundo-fixture-operator',type:'User'};
  const github={action:'created',installation:{id:73001},repository:{id:71001,full_name:'rundo-fixture/example-repo',private:true},
    sender:fixtureGitHubActor,issue:{id:74041,number:41,state:'open'},
    comment:{id:75001,body:'/rundo synthetic private GitHub task',user:fixtureGitHubActor}};
  const githubHeaders={'x-github-event':'issue_comment','x-github-delivery':randomUUID(),'x-hub-signature-256':'sha256='+
    createHmac('sha256',derive('github')).update(JSON.stringify(github)).digest('hex')};
  const githubPath='/v1/mock/channels/github';
  const githubResponse=await post(githubPath,github,githubHeaders);
  assert.equal(githubResponse.status,201);
  const {id:githubId}=await githubResponse.json() as {id:string};
  assert.deepEqual(await (await post(githubPath,github,{...githubHeaders,'x-github-delivery':randomUUID()})).json(),
    {id:githubId,duplicate:true});
  const githubPreview=await get(githubPath+'/preview?thread=github-71001:41');
  assert.equal(githubPreview.status,200);
  const githubCard=await githubPreview.text();
  assert.doesNotMatch(githubCard,/synthetic private GitHub task|rundo-fixture-operator/);
  assert.deepEqual((JSON.parse(githubCard) as {pending:Array<{taskId:string}>}).pending.map(x=>x.taskId),[githubId]);
  const base={v:1,nodeId:'smoke-device'};
  const register={...base,op:'register',requestId:randomUUID()};
  assert.equal((await post(device,register)).status,403);
  assert.deepEqual(await probeDeviceSocket(register),{v:1,error:'unpaired'});
  const pairing=await post('/v1/mock/pair',{...base,op:'issue'});
  assert.equal(pairing.status,200);
  const {challengeId,code}=await pairing.json() as {challengeId:string;code:string};
  const redeem={...base,op:'redeem',challengeId,code};
  assert.equal((await post('/v1/mock/pair',redeem)).status,200);
  const pendingPair={v:1,nodeId:'pending-pair'};
  const pendingCode=await (await post('/v1/mock/pair',{...pendingPair,op:'issue'})).json() as {challengeId:string;code:string};
  const opened=await post(device,register);
  assert.equal(opened.status,200);
  const {leaseId}=await opened.json() as {leaseId:string};
  const frame={...base,leaseId,op:'status',seq:1,state:'busy'};
  assert.deepEqual(await (await post(device,frame)).json(),{v:1,ack:1,duplicate:false});
  const restartTask=await post('/v1/tasks',{channel:'cli',installation:'restart',thread:'proof',
    messageId:randomUUID(),text:'synthetic in-flight restart'});
  const {task:restart}=await restartTask.json() as {task:{id:string}};
  let originalId:string|undefined;
  for(let i=0;i<100;i++){
    const result=await (await get('/v1/tasks/'+restart.id)).json() as {task:{state:string;externalId:string}};
    if(result.task.state==='running'){originalId=result.task.externalId;break;}
    await delay(20);
  }
  assert.ok(originalId,'Mock execution running before restart');
  const hostedRequest={taskId:restart.id,seconds:60};
  const planned=await post('/v1/mock/hosted/plans',hostedRequest);
  assert.equal(planned.status,200);
  const {plan:{actionDigest}}=await planned.json() as {plan:{actionDigest:string}};
  const reserve='/v1/mock/hosted/leases';
  assert.equal((await post(reserve,{...hostedRequest,actionDigest,approved:false})).status,400);
  assert.equal((await post(reserve,{...hostedRequest,actionDigest:'0'.repeat(64),approved:true})).status,409);
  const reserved=await post(reserve,{...hostedRequest,actionDigest,approved:true});
  assert.equal(reserved.status,201);
  const {lease:hosted,providerStarted}=await reserved.json() as {lease:{id:string;taskId:string;state:string};providerStarted:boolean};
  assert.equal(providerStarted,false);
  assert.equal(hosted.taskId,restart.id);
  const provisionPath=reserve+'/'+hosted.id+'/provision',provisionInput={...hostedRequest,actionDigest,approved:true};
  assert.equal((await post(provisionPath,{...provisionInput,approved:false})).status,400);
  const provisioned=await post(provisionPath,provisionInput);
  assert.equal(provisioned.status,200);
  const synthetic=await provisioned.json() as {resource:{state:string;resourceId:string};mockOnly:boolean;providerStarted:boolean};
  assert.equal(synthetic.mockOnly,true);
  assert.equal(synthetic.providerStarted,false);
  assert.equal(synthetic.resource.state,'ready');
  assert.match(synthetic.resource.resourceId,/^fixture_[a-f0-9-]{36}$/);
  const rehearsal=reserve+'/'+hosted.id+'/credential-rehearsal';
  assert.equal((await post(rehearsal,{...provisionInput,apiKey:'synthetic rejected extra field'})).status,400);
  const sealed=await (await post(rehearsal,provisionInput)).json() as {state:string;mockOnly:boolean};
  assert.equal(sealed.state,'sealed');
  const verified=await (await post(rehearsal+'/consume',provisionInput)).json() as {state:string;providerStarted:boolean};
  assert.equal(verified.state,'verified');
  assert.equal(verified.providerStarted,false);
  assert.equal((await post(rehearsal+'/consume',provisionInput)).status,409);


  await stop();
  await start();
  const webHistory=await get('/v1/web/tasks');
  assert.equal(webHistory.status,200);
  const webList=await webHistory.text();
  assert.match(webList,new RegExp(webTask));
  assert.doesNotMatch(webList,/private Web smoke/);
  const restartProof=await get('/v1/tasks/'+restart.id+'/events');
  assert.match(await restartProof.text(),/event: terminal/);
  const recovered=await (await get('/v1/tasks/'+restart.id)).json() as {task:{state:string;externalId:string}};
  assert.equal(recovered.task.state,'succeeded');
  assert.equal(recovered.task.externalId,originalId);
  assert.deepEqual(await (await get(provisionPath)).json(),{resource:{state:'review'},mockOnly:true,providerStarted:false});
  const retired=await (await get(reserve+'/'+hosted.id)).json() as {lease:{state:string}};
  assert.equal(retired.lease.state,'released');
  assert.equal((await post(reserve,provisionInput)).status,409);
  assert.equal((await post(reserve+'/'+hosted.id+'/release',{})).status,200);
  assert.equal((await post('/v1/mock/pair',redeem)).status,409);
  const redeemPending={...pendingPair,challengeId:pendingCode.challengeId,code:pendingCode.code,op:'redeem'};
  assert.equal((await post('/v1/mock/pair',redeemPending)).status,200);
  assert.equal((await post('/v1/mock/pair',redeemPending)).status,409);
  assert.deepEqual(await (await post(device,frame)).json(),{v:1,ack:1,duplicate:true});
  const resume={...base,leaseId,op:'resume',after:0};
  const snapshot={v:1,nextAfter:1,events:[{seq:1,state:'busy'}]};
  assert.deepEqual(await (await post(device,resume)).json(),snapshot);
  assert.deepEqual(await probeDeviceSocket(resume),snapshot);
  assert.equal((await post('/v1/mock/route',{execution:'local',nodeId:base.nodeId})).status,404);
  assert.equal((await post(device,{...frame,seq:2,state:'idle'})).status,200);
  assert.deepEqual(await (await post('/v1/mock/route',{execution:'local',nodeId:base.nodeId})).json(),
    {v:1,plan:{agentId:'preview-mock-device',execution:'local',nodeId:base.nodeId},dispatched:false});
  assert.equal((await post('/v1/mock/route',{execution:'local',nodeId:base.nodeId,requires:['recovery']})).status,404);
  const relayTask=await post('/v1/tasks',{channel:'cli',installation:'relay-proof',thread:'relay',
    messageId:randomUUID(),text:'synthetic handoff text not exposed'});
  const relayId=(await relayTask.json() as {task:{id:string}}).task.id;
  const relayOffer=await post('/v1/mock/device-offers',{...base,taskId:relayId,requestId:randomUUID()});
  assert.equal(relayOffer.status,201);
  const {id:offerId,expiresAt}=await relayOffer.json() as {id:string;expiresAt:number};
  const handoff=await probeDeviceSocket({...base,leaseId,op:'resume',after:2},
    {...base,leaseId,op:'offers'},{...base,leaseId,op:'offer_ack',offerId},
    {...base,leaseId,op:'offer_report',offerId,seq:1,checkpoint:'started'});
  assert.match(JSON.stringify(handoff[1]),new RegExp(relayId));
  assert.doesNotMatch(JSON.stringify(handoff),/synthetic handoff text/);
  assert.deepEqual(handoff[2],{v:1,offerId,duplicate:false});
  assert.deepEqual(handoff[3],{v:1,offerId,ack:1,duplicate:false,mockOnly:true});
  assert.deepEqual(await (await get('/v1/mock/device-offers/'+offerId+'/events')).json(),
    {events:[{seq:1,checkpoint:'started'}],state:'accepted',expiresAt,mockOnly:true});

  const offerHistoryPath='/v1/tasks/'+relayId+'/mock-device-offers';
  const offerHistory=await get(offerHistoryPath);
  assert.equal(offerHistory.status,200);
  const offerHistoryText=await offerHistory.text();
  assert.deepEqual(JSON.parse(offerHistoryText),{mockOnly:true,taskId:relayId,hasMore:false,
    offers:[{state:'accepted',expiresAt,events:[{seq:1,checkpoint:'started'}]}]});
  assert.doesNotMatch(offerHistoryText,new RegExp(offerId+'|'+leaseId+'|synthetic handoff text'));
  const run=promisify(execFile),pair=['pair','mock'];
  const issued=await run(process.execPath,[localEntry,...pair,'issue','smoke-cli'],{cwd:root,env,timeout:5000});
  const cliChallenge=JSON.parse(issued.stdout) as {challengeId:string;code:string;mockOnly:boolean};
  assert.equal(cliChallenge.mockOnly,true);
  const redeemCli=run(process.execPath,[localEntry,...pair,'redeem','smoke-cli',cliChallenge.challengeId,'--code-stdin'],
    {cwd:root,env,timeout:5000});
  redeemCli.child.stdin?.end(cliChallenge.code+'\n');
  assert.deepEqual(JSON.parse((await redeemCli).stdout),{kind:'paired',nodeId:'smoke-cli',mockOnly:true});
  const statusCli=await run(process.execPath,[localEntry,...pair,'status','smoke-cli'],{cwd:root,env,timeout:5000});
  assert.deepEqual(JSON.parse(statusCli.stdout),{kind:'status',paired:true,mockOnly:true});
  const deviceCli=await promisify(execFile)(process.execPath,[localEntry,'device','mock-batch','smoke-cli','idle','busy','idle'],
    {cwd:root,env,timeout:5000});
  assert.deepEqual(JSON.parse(deviceCli.stdout),{nodeId:'smoke-cli',acknowledged:3,mockOnly:true});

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
  for(const [provider,originalThread,taskId] of [
    ['slack','CFIXTURE:'+fixtureTime+'.000001',slackId],
    ['feishu','oc_fixture:om_root',feishuId],
    ['telegram','-1000712345:42:86',telegramId],
  ] as const){
    const path='/v1/mock/channels/'+provider+'/receipts';
    let stored:Array<{id:string;taskId:string;state:string}>=[];
    for(let i=0;i<100;i++){
      const response=await get(path+'?thread='+encodeURIComponent(originalThread));
      assert.equal(response.status,200);
      stored=(await response.json() as {messages:typeof stored}).messages;
      if(stored.length)break;
      await delay(20);
    }
    const id=taskId+':terminal';
    assert.deepEqual(stored,[{id,taskId,state:'succeeded'}]);
    const body={thread:originalThread,id};
    const other=provider==='slack'?'feishu':'slack';
    assert.ok([400,404].includes((await post('/v1/mock/channels/'+other+'/receipts/ack',body)).status));
    assert.deepEqual(await (await post(path+'/ack',body)).json(),{id,duplicate:false});
    assert.deepEqual(await (await post(path+'/ack',body)).json(),{id,duplicate:true});
  }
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
  assert.equal((await get('/__test/console')).status,200);
  const rejected=await fetch(origin+'/__test/console',{headers:{origin:'http://outside.invalid'}});
  assert.equal(rejected.status,403);

  let scheduleResult:undefined|{id:string;state:string;issuedRuns:number;lastTaskId:string};
  for(let i=0;i<120;i++){
    const listing=await (await get('/v1/mock/schedules')).text();
    assert.doesNotMatch(listing,/synthetic scheduled status/);
    const rows=(JSON.parse(listing) as {schedules:Array<NonNullable<typeof scheduleResult>>}).schedules;
    scheduleResult=rows.find(row=>row.id===scheduleId);
    if(scheduleResult?.state==='complete')break;
    await delay(45);
  }
  assert.equal(scheduleResult?.state,'complete');
  assert.equal(scheduleResult?.issuedRuns,1);
  assert.ok(scheduleResult?.lastTaskId);
  const scheduleTrace=await get('/v1/tasks/'+scheduleResult.lastTaskId+'/events');
  assert.match(await scheduleTrace.text(),/event: terminal/);
  const fragmentPath='/v1/mock/channels/slack/fragments';
  const sign=(value:object)=>({'x-slack-request-timestamp':fixtureTime,'x-slack-signature':'v0='+
    createHmac('sha256',derive('slack')).update('v0:'+fixtureTime+':').update(JSON.stringify(value)).digest('hex')});
  const fragment=(text:string)=>({...slack,event_id:'Ev'+randomBytes(10).toString('hex'),
    event:{...slack.event,thread_ts:fixtureTime+'.000003',text:'<@UBOTFIXTURE> '+text}});
  const alpha=fragment('synthetic one'),beta=fragment('synthetic two');
  const buffered=await post(fragmentPath,alpha,sign(alpha));assert.equal(buffered.status,202);
  const groupId=(await buffered.json() as {groupId:string}).groupId;
  const appended=await post(fragmentPath,beta,sign(beta));assert.equal(appended.status,202);
  assert.equal((await appended.json() as {groupId:string}).groupId,groupId);
  const direct=await post('/v1/mock/channels/slack',alpha,sign(alpha));assert.equal(direct.status,409);
  const shortcut=fragment('/synthetic command');assert.equal((await post(fragmentPath,shortcut,sign(shortcut))).status,201);
  let merged:string|undefined;
  for(let i=0;i<70;i++){
    const result=(await (await post(fragmentPath,alpha,sign(alpha))).json()) as {taskId?:string};
    merged=result.taskId;
    if(merged)break;
    await delay(40);
  }
  assert.ok(merged);
  assert.equal((await (await get('/v1/tasks/'+merged)).json() as {task:{text:string}}).task.text,'synthetic one\nsynthetic two');
  const pending=await scheduleCli(process.execPath,[localEntry,'schedule','mock','add',randomUUID(),'86400','1','--',
    'synthetic stopped schedule'],{cwd:root,env,timeout:5000});
  const pendingId=(JSON.parse(pending.stdout) as {schedule:{id:string}}).schedule.id;
  const stoppedSchedule=await scheduleCli(process.execPath,[localEntry,'schedule','mock','stop',pendingId],
    {cwd:root,env,timeout:5000});
  assert.equal((JSON.parse(stoppedSchedule.stdout) as {schedule:{state:string}}).schedule.state,'stopped');
  const scheduleList=await scheduleCli(process.execPath,[localEntry,'schedule','mock','list'],{cwd:root,env,timeout:5000});
  assert.doesNotMatch(scheduleList.stdout,/synthetic.*schedul/);
  assert.equal((JSON.parse(scheduleList.stdout) as {schedules:unknown[]}).schedules.length,2);
  const job=await post('/v1/tasks',{channel:'cli',installation:'agent-webhook-proof',thread:'local',
    messageId:randomUUID(),text:'synthetic callback'});
  const callbackId=(await job.json() as {task:{id:string}}).task.id;
  let callbackExecution:string|null=null;
  for(let i=0;i<100;i++){
    const body=await (await get('/v1/tasks/'+callbackId)).json() as {task:{externalId:string|null}};
    if(body.task.externalId){callbackExecution=body.task.externalId;break;}
    await delay(20);
  }
  assert.ok(callbackExecution);
  const callbackPath='/v1/mock/tasks/'+callbackId+'/agent-callback';
  const callback={externalId:callbackExecution,seq:1,state:'failed'};
  const callbackTime=String(Date.now());
  const callbackSig='v1='+createHmac('sha256',Buffer.from(agentSecret,'hex'))
    .update('rundo/mock-agent/v1\n'+callbackId+'\n'+callbackTime+'\n').update(JSON.stringify(callback)).digest('hex');
  assert.equal((await post(callbackPath,callback)).status,401);
  const callbackResult=await post(callbackPath,callback,{
    'x-rundo-agent-time':callbackTime,'x-rundo-agent-signature':callbackSig,
  });
  if(callbackResult.status===200){
    assert.deepEqual(await callbackResult.json(),{seq:1,state:'failed',duplicate:false});
  }else{
    // The ordinary Mock may have completed before a slow test can submit.
    assert.equal(callbackResult.status,409);
    const final=await (await get('/v1/tasks/'+callbackId)).json() as {task:{state:string}};
    assert.equal(final.task.state,'succeeded');
  }
  console.log('Rundo 回环验收通过：托管模拟预约、只读模拟定时任务、模拟配对、HTTP 与 WebSocket 重启续传、Slack／飞书／Telegram 合成接单和回执、GitHub 合成接单和待审批、签名接单、原线程回执、只读任务树、模拟转向、文本产物、状态续流、MCP 工具桥和控制台。仅使用 Mock。');
}catch(error){
  console.error(error instanceof Error?error.message:'Rundo 回环验收失败');
  process.exitCode=1;
}finally{
  await stop();await rm(data,{recursive:true,force:true});
}
