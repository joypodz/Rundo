import {createCipheriv,createHash,randomUUID} from 'node:crypto';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {mapFixtureOrigins} from '../helpers/msw-loopback.ts';
import {afterAll,afterEach,beforeAll,expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {channelStatusSender} from '../../apps/server/src/gateway/channel-status.ts';
import {RuntimeStatusCardUrl} from '../../apps/server/src/gateway/status-card-url.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';

const server=setupServer();
const fixtureOrigins=new Map([
  ['https://slack.com','http://127.0.0.1:19101'],
  ['https://open.feishu.cn','http://127.0.0.1:19102'],
  ['https://api.telegram.org','http://127.0.0.1:19103'],
]);
let restoreFetch:()=>void;
beforeAll(()=>{
  server.listen({onUnhandledFrame:'error'});
  restoreFetch=mapFixtureOrigins(fixtureOrigins);
});
afterEach(()=>server.resetHandlers());
afterAll(()=>{restoreFetch?.();server.close();});

const workspaceUrl='https://rundo.example.test/';
it.each([false,true])('sends only an owner-requested Telegram status to the original topic (card=%s)',async(card)=>{
  const owner={tenant:'fixture',actor:'owner'},token='af'.repeat(32),db=new DatabaseSync(':memory:');
  const telegram={installation:'operator-binding',user:'1855',chat:'-200022',topic:'40',bot:'samplebot',
    webhookSecret:'synthetic_received_token_only',statusToken:'12345678:synthetic_bearer_never_live',...(card?{statusCardUrl:workspaceUrl}:{})};
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',telegram,hooks:{async bind(){return undefined;},onText(){}}});
  const ledger=new SqliteRuntimeLedger(db),base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+token};
  const observed=vi.fn(),command='/rundo@samplebot';
  let wrongThread=false;
  server.use(http.post('http://127.0.0.1:19103/bot'+telegram.statusToken+'/sendMessage',async({request})=>{
    observed(await request.json());
    return HttpResponse.json({ok:true,result:{message_id:328,chat:{id:-200022},
      message_thread_id:wrongThread?41:40,reply_to_message:{message_id:327}}});
  }));
  async function receive(updateId:number){
    const value={update_id:updateId,message:{message_id:327,chat:{id:-200022,type:'supergroup'},from:{id:1855,is_bot:false},
      message_thread_id:40,text:command+' private synthetic text',entities:[{offset:0,length:command.length,type:'bot_command'}]}};
    const response=await runtime.app.request('/v1/runtime/channels/telegram/events',{
      method:'POST',body:JSON.stringify(value),headers:{'x-telegram-bot-api-secret-token':telegram.webhookSecret}});
    expect(response.status).toBe(200);
    const rows=(await (await runtime.app.request(base,{headers})).json()) as {items:{id:string;state:string}[]};
    return ledger.get(owner,rows.items.find(item=>item.state==='queued')!.id)!;
  }
  function finish(task:Awaited<ReturnType<typeof receive>>){
    const gate=task.approval!;
    ledger.decideApproval(owner,task.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    ledger.begin(owner,task.id);ledger.attach(owner,task.id,'synthetic-run');
    ledger.finish(owner,task.id,'synthetic-run',{state:'succeeded',summary:'private synthetic result'});
  }
  const send=(id:string,state='succeeded',provided=headers)=>runtime.app.request(base+'/'+id+'/send-status',{
    method:'POST',headers:provided,body:JSON.stringify({state})});
  try{
    const first=await receive(1234);
    expect((await send(first.id)).status).toBe(409);
    finish(first);
    expect((await send(first.id,'failed')).status).toBe(409);
    expect((await send(first.id,'succeeded',{authorization:'fixture rejected'})).status).toBe(401);
    expect(observed).not.toHaveBeenCalled();
    const deliveries=await Promise.all([send(first.id),send(first.id)]);
    expect(deliveries.map(r=>r.status).sort()).toEqual([200,409]);
    expect(observed).toHaveBeenCalledExactlyOnceWith({
      chat_id:-200022,message_thread_id:40,reply_parameters:{message_id:327,allow_sending_without_reply:false},
      text:'Rundo 任务 '+first.id+'：已完成。',
      ...(card?{reply_markup:{inline_keyboard:[[{text:'打开 Rundo 工作台',url:workspaceUrl}]]}}:{}),
    });
    expect((await (await runtime.app.request(base+'/'+first.id,{headers})).json())).toMatchObject({statusDelivery:'sent'});
    const second=await receive(1235);finish(second);wrongThread=true;
    expect((await send(second.id)).status).toBe(502);
    expect((await send(second.id)).status).toBe(409);
    expect(observed).toHaveBeenCalledTimes(2);
  }finally{await runtime.close();db.close();}
},20_000);

it.each([false,true])('keeps Slack and Feishu status private and refuses a receipt for another thread (card=%s)',async(card)=>{
  const slackToken='xoxb-fixture'+'NotARealToken'.repeat(2),feishuToken='fixture_feishu_status_not_a_real_token';
  const slackThread='1700000000.000003',messageId='om_fixture_root';
  const chosen=channelStatusSender({
    slack:{app:'A123',team:'T123',bot:'U123',user:'U222',channel:'C123',signingSecret:'SyntheticSigningOnly00',statusToken:slackToken,...(card?{statusCardUrl:workspaceUrl}:{})},
    feishu:{installation:'fixture',app:'cli_fixture',tenant:'tenant_fixture',user:'ou_sender',bot:'ou_bot',chat:'oc_fixture',
      encryptKey:'fixture-encrypt-key',verificationToken:'fixture-verify-key',statusToken:feishuToken,...(card?{statusCardUrl:workspaceUrl}:{})},
  });
  const identity={tenant:'fixture',actor:'owner'},db=new DatabaseSync(':memory:');
  const ledger=new SqliteRuntimeLedger(db);
  try{
    function task(channel:'slack'|'feishu',thread:string){
      const {task}=ledger.receive(identity,{channel,installation:channel==='feishu'?'feishu-live-fixture':'fixture',thread,messageId:'fixture-intake-channel',text:'never-send-prompt'},'local-acp');
      return {...task,state:'failed' as const,summary:'never-send-summary'};
    }
    const slack=task('slack','C123:'+slackThread),feishu=task('feishu','oc_fixture:'+messageId);
    const slackBody=vi.fn(),feishuBody=vi.fn();
    let matching=true;
    let feishuProof:unknown;
    server.use(http.post('http://127.0.0.1:19101/api/chat.postMessage',async({request})=>{
      slackBody(request.headers.get('authorization'),await request.json());
      return HttpResponse.json({ok:true,channel:'C123',ts:'1700000000.000010',message:{thread_ts:matching?slackThread:'1700000000.000099'}});
    }),http.post('http://127.0.0.1:19102/open-apis/im/v1/messages/'+messageId+'/reply',async({request})=>{
      feishuBody(request.headers.get('authorization'),await request.json());
      return HttpResponse.json(feishuProof??{code:0,data:{root_id:matching?messageId:'om_other',message_id:'om_new_message'}});
    }));
    await chosen!.send(slack);
    await chosen!.send(feishu);
    expect(slackBody).toHaveBeenCalledExactlyOnceWith('Bearer '+slackToken,{
      channel:'C123',thread_ts:slackThread,text:'Rundo 任务 '+slack.id+'：未完成。',mrkdwn:false,unfurl_links:false,unfurl_media:false,
      ...(card?{blocks:[{type:'section',text:{type:'plain_text',text:'Rundo 任务 '+slack.id+'：未完成。'}},
        {type:'actions',elements:[{type:'button',action_id:'rundo_open_workspace',
          text:{type:'plain_text',text:'打开 Rundo 工作台'},url:workspaceUrl}]}]}:{}),
    });
    expect(feishuBody).toHaveBeenCalledExactlyOnceWith('Bearer '+feishuToken,{
      msg_type:card?'interactive':'text',reply_in_thread:true,content:expect.any(String),
      uuid:expect.stringMatching(/^[a-f0-9-]{36}$/),
    });
    expect(JSON.parse(feishuBody.mock.calls[0][1].content)).toEqual(card?{
      schema:'2.0',header:{title:{tag:'plain_text',content:'Rundo 任务 '+feishu.id+'：未完成。'}},
      body:{elements:[{tag:'button',type:'default',text:{tag:'plain_text',content:'打开 Rundo 工作台'},
        behaviors:[{type:'open_url',default_url:workspaceUrl}]}]},
    }:{text:'Rundo 任务 '+feishu.id+'：未完成。'});
    expect(JSON.stringify([...slackBody.mock.calls,...feishuBody.mock.calls])).not.toMatch(/never-send-(prompt|summary)/);
    matching=false;
    await expect(chosen!.send(slack)).rejects.toThrow('渠道状态发送未确认');
    await expect(chosen!.send(feishu)).rejects.toThrow('渠道状态发送未确认');
    const before=feishuBody.mock.calls.length;
    await expect(chosen!.send({...feishu,installation:'feishu-live-old'})).rejects.toThrow('渠道状态发送未确认');
    expect(feishuBody.mock.calls).toHaveLength(before);
    for(const data of [
      {root_id:messageId}, // A cited thread alone does not identify a newly sent card.
      {root_id:messageId,message_id:messageId},
      {root_id:'om_other',parent_id:messageId,message_id:'om_new_message'},
      {root_id:messageId,message_id:'om_new_message',chat_id:'oc_other'},
    ]){
      feishuProof={code:0,data};
      await expect(chosen!.send(feishu)).rejects.toThrow('渠道状态发送未确认');
    }
    feishuProof={code:999,data:{root_id:messageId,message_id:'om_new_message'}};
    await expect(chosen!.send(feishu)).rejects.toThrow('渠道状态发送未确认');
    feishuProof={code:0,data:{parent_id:messageId,message_id:'om_new_message',chat_id:'oc_fixture'}};
    await expect(chosen!.send(feishu)).resolves.toBe('om_new_message');
  }finally{db.close();}
});

it('only accepts a fixed HTTPS workspace address, with no credentials or task parameters',()=>{
  for(const input of ['http://example.test','https://user:pass@example.test/','https://example.test/?token=fixture',
    'https://example.test/#task','https://example.test/?','https://example.test/%3F','https://example.test/a/../b',
    'https://example.test/\\other','https://EXAMPLE.test/'])expect(RuntimeStatusCardUrl.safeParse(input).success,input).toBe(false);
  expect(RuntimeStatusCardUrl.parse('https://rundo.example.test/workspace')).toBe('https://rundo.example.test/workspace');
});

it('sends a single owner-requested approval card, without granting approval or exposing the prompt',async()=>{
  const owner={tenant:'fixture',actor:'owner'},token='bc'.repeat(32),db=new DatabaseSync(':memory:');
  const telegram={installation:'review-binding',user:'1855',chat:'-200022',topic:'40',bot:'samplebot',
    webhookSecret:'synthetic_received_token_only',statusToken:'12345678:synthetic_bearer_never_live',statusCardUrl:workspaceUrl};
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',telegram,hooks:{async bind(){return undefined;},onText(){}}});
  const base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+token};
  const observed=vi.fn(),command='/rundo@samplebot';
  let accepted=true;
  server.use(http.post('http://127.0.0.1:19103/bot'+telegram.statusToken+'/sendMessage',async({request})=>{
    observed(await request.json());
    return accepted?HttpResponse.json({ok:true,result:{message_id:328,chat:{id:-200022},
      message_thread_id:40,reply_to_message:{message_id:327}}}):HttpResponse.json({ok:false},{status:502});
  }));
  async function receive(updateId:number){
    const value={update_id:updateId,message:{message_id:327+updateId-1910,chat:{id:-200022,type:'supergroup'},
      from:{id:1855,is_bot:false},message_thread_id:40,text:command+' confidential review prompt',
      entities:[{offset:0,length:command.length,type:'bot_command'}]}};
    const response=await runtime.app.request('/v1/runtime/channels/telegram/events',{
      method:'POST',body:JSON.stringify(value),headers:{'x-telegram-bot-api-secret-token':telegram.webhookSecret}});
    expect(response.status).toBe(200);
    const listed=await (await runtime.app.request(base,{headers})).json() as {items:{id:string}[]};
    return await Promise.all(listed.items.map(async ({id})=>await (await runtime.app.request(base+'/'+id,{headers})).json() as
      {task:{id:string;approval:{id:string;actionDigest:string;state:string}};approvalNotice:null|string}));
  }
  const notify=(id:string,body:object,authorization=headers.authorization)=>runtime.app.request(base+'/'+id+'/send-approval-notice',{
    method:'POST',headers:{authorization},body:JSON.stringify(body),
  });
  try{
    const [{task,approvalNotice}]=await receive(1910);
    const proof={approvalId:task.approval.id,actionDigest:task.approval.actionDigest};
    expect(approvalNotice).toBeNull();
    expect((await notify(task.id,proof,'fixture unauthorized')).status).toBe(401);
    expect((await notify(task.id,{...proof,actionDigest:'0'.repeat(64)})).status).toBe(409);
    expect(observed).not.toHaveBeenCalled();
    expect((await Promise.all([notify(task.id,proof),notify(task.id,proof)])).map(x=>x.status).sort()).toEqual([200,409]);
    expect(observed).toHaveBeenCalledExactlyOnceWith({chat_id:-200022,message_thread_id:40,
      reply_parameters:{message_id:327,allow_sending_without_reply:false},reply_markup:{inline_keyboard:[[{text:'打开 Rundo 工作台',url:workspaceUrl}]]},
      text:'Rundo 任务 '+task.id+'：请打开工作台查看审批状态。'});
    expect(await (await runtime.app.request(base+'/'+task.id,{headers})).json()).toMatchObject({
      task:{state:'queued',approval:{state:'pending'}},approvalNotice:'sent',
    });
    const next=(await receive(1911)).find(x=>x.task.id!==task.id)!.task;
    accepted=false;
    const second={approvalId:next.approval.id,actionDigest:next.approval.actionDigest};
    expect((await notify(next.id,second)).status).toBe(502);
    expect((await notify(next.id,second)).status).toBe(409);
    expect(observed).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(observed.mock.calls)).not.toMatch(/confidential review prompt/);
    expect(JSON.stringify(observed.mock.calls)).not.toContain(proof.actionDigest);
  }finally{await runtime.close();db.close();}
});

it('accepts Telegram native approvals only for the registered original reply, owner and confirmed card',async()=>{
  const owner={tenant:'fixture',actor:'owner'},token='cd'.repeat(32),db=new DatabaseSync(':memory:');
  const telegram={installation:'native-binding',user:'1855',chat:'-200022',topic:'40',bot:'samplebot',directApproval:true,
    webhookSecret:'synthetic_received_token_only',statusToken:'12345678:synthetic_bearer_never_live',statusCardUrl:workspaceUrl};
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',telegram,hooks:{async bind(){return undefined;},onText(){}}});
  const base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'};
  const chat={id:-200022,type:'supergroup'},topic=40,command='/rundo@samplebot';
  let card:Record<string,unknown>|undefined;
  server.use(http.post('http://127.0.0.1:19103/bot'+telegram.statusToken+'/sendMessage',async({request})=>{
    card=await request.json() as Record<string,unknown>;
    return HttpResponse.json({ok:true,result:{message_id:328,chat,message_thread_id:topic,reply_to_message:{message_id:327}}});
  }));
  const incoming=(value:object,secret=telegram.webhookSecret)=>runtime.app.request('/v1/runtime/channels/telegram/events',{
    method:'POST',headers:{'x-telegram-bot-api-secret-token':secret},body:JSON.stringify(value),
  });
  try{
    expect((await incoming({update_id:1960,message:{message_id:327,chat,from:{id:1855,is_bot:false},message_thread_id:topic,
      text:command+' native prompt',entities:[{offset:0,length:command.length,type:'bot_command'}]}})).status).toBe(200);
    const {items}=await (await runtime.app.request(base,{headers})).json();
    const id=items[0].id,detail=async()=>(await (await runtime.app.request(base+'/'+id,{headers})).json()).task;
    const gate=(await detail()).approval;
    expect((await runtime.app.request(base+'/'+id+'/send-approval-notice',{method:'POST',headers,
      body:JSON.stringify({approvalId:gate.id,actionDigest:gate.actionDigest})})).status).toBe(200);
    const [,actions]=(card?.reply_markup as {inline_keyboard:{callback_data:string}[][]}).inline_keyboard;
    const [approve,reject]=actions.map(x=>x.callback_data);
    expect(Buffer.byteLength(approve)).toBeLessThanOrEqual(64);
    expect(JSON.stringify(card)).not.toContain(gate.actionDigest);
    const from={id:1855,is_bot:false};
    const msg={message_id:328,date:1700000001,chat,message_thread_id:topic,from:{is_bot:true,username:telegram.bot},
      reply_to_message:{message_id:327,chat,message_thread_id:topic}};
    const click=(data:string,override:object={},secret?:string)=>incoming({update_id:1961,
      callback_query:{id:'client_approval_fixture',from,message:msg,data,...override}},secret);
    expect((await click(approve,{},'incorrect_secret')).status).toBe(401);
    expect((await click(approve,{from:{...from,id:99}})).status).toBe(403);
    expect(await (await click(approve,{message:{...msg,reply_to_message:{...msg.reply_to_message,message_id:666}}})).json())
      .toMatchObject({text:'审批未确认，请打开工作台核对。'});
    expect((await detail()).approval.state).toBe('pending');
    expect(await (await click(approve)).json()).toMatchObject({method:'answerCallbackQuery',text:'已批准执行'});
    expect(await (await click(approve)).json()).toMatchObject({text:'已批准执行'});
    expect(await (await click(reject)).json()).toMatchObject({text:'审批未确认，请打开工作台核对。'});
    expect((await detail()).approval.state).toBe('approved');
  }finally{await runtime.close();db.close();}
});

it('requires the verified Feishu card message ID and operator for native approval',async()=>{
  const owner={tenant:'fixture',actor:'owner'},token='ce'.repeat(32),db=new DatabaseSync(':memory:');
  const feishu={installation:'native-binding',app:'cli_fixture',tenant:'tenant_fixture',user:'ou_owner',bot:'ou_bot',
    chat:'oc_fixture',encryptKey:'fixture-encryption-key',verificationToken:'fixture-verification',directApproval:true,intakeReceipt:true,
    statusToken:'fixture_feishu_status_not_a_real_token',statusCardUrl:workspaceUrl};
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',feishu,hooks:{async bind(){return undefined;},onText(){}}});
  const base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'};
  const root='om_fixture_root',messageId='om_fixture_notice';
  const timestamp=String(Math.floor(Date.now()/1000)),nonce='test-nonce';
  type Button={behaviors:{value:{rundo_decision:string;rundo_value:string}}[]};
  let card:{body:{elements:Button[]}}|undefined;
  const intakeStarted=Promise.withResolvers<void>(),releaseIntake=Promise.withResolvers<void>();
  server.use(http.post('http://127.0.0.1:19102/open-apis/im/v1/messages/'+root+'/reply',async({request})=>{
    const body=await request.json() as {content:string};
    if(body.content.includes('已接单')){
      intakeStarted.resolve();
      await releaseIntake.promise; // An unrelated provider write is deliberately still in flight.
      return HttpResponse.json({code:0,data:{root_id:root,message_id:'om_intake_receipt'}});
    }
    card=JSON.parse(body.content);
    return HttpResponse.json({code:0,data:{root_id:root,message_id:messageId}});
  }));
  const signed=(event_type:string,event:object,mode='signed')=>{
    const header={event_type,app_id:feishu.app,tenant_key:feishu.tenant,token:feishu.verificationToken,event_id:'ev_notice'};
    const key=createHash('sha256').update(feishu.encryptKey).digest(),iv=Buffer.alloc(16,11);
    const cipher=createCipheriv('aes-256-cbc',key,iv);
    const body=JSON.stringify({encrypt:Buffer.concat([iv,cipher.update(JSON.stringify({schema:'2.0',header,event})),cipher.final()]).toString('base64')});
    const signature=createHash('sha256').update(timestamp+nonce+feishu.encryptKey).update(body).digest('hex');
    return runtime.app.request('/v1/runtime/channels/feishu/events',{method:'POST',body,
      headers:mode==='signed'?{'x-lark-request-timestamp':timestamp,'x-lark-request-nonce':nonce,'x-lark-signature':signature}:{}});
  };
  try{
    const incoming={sender:{sender_type:'user',sender_id:{open_id:feishu.user}},message:{message_id:root,
      chat_id:feishu.chat,chat_type:'p2p',message_type:'text',content:JSON.stringify({text:'private synthetic Feishu input'})}};
    expect((await signed('im.message.receive_v1',incoming)).status).toBe(200);
    const {items}=await (await runtime.app.request(base,{headers})).json();
    const id=items[0].id,detail=async()=>(await (await runtime.app.request(base+'/'+id,{headers})).json()).task;
    const gate=(await detail()).approval;
    expect((await runtime.app.request(base+'/'+id+'/send-approval-notice',{method:'POST',headers,
      body:JSON.stringify({approvalId:gate.id,actionDigest:gate.actionDigest})})).status).toBe(200);
    const [,approve,reject]=card!.body.elements;
    expect(JSON.stringify(card)).not.toContain(gate.actionDigest);
    const action={operator:{open_id:feishu.user,tenant_key:feishu.tenant},
      context:{open_chat_id:feishu.chat,open_message_id:messageId},action:{tag:'button',value:approve.behaviors[0].value}};
    expect((await signed('card.action.trigger',action,'unsigned')).status).toBe(401);
    expect((await signed('card.action.trigger',{...action,operator:{open_id:'ou_other'}})).status).toBe(401);
    const different=await signed('card.action.trigger',{...action,context:{...action.context,open_message_id:'om_wrong'}});
    expect(await different.json()).toMatchObject({toast:{type:'warning'}});
    expect((await detail()).approval.state).toBe('pending');
    void runtime.pump();
    await intakeStarted.promise;
    expect(await (await signed('card.action.trigger',action)).json()).toMatchObject({toast:{type:'success'}});
    expect(await (await signed('card.action.trigger',action)).json()).toMatchObject({toast:{type:'success'}});
    const incompatible={...action,action:{tag:'button',value:reject.behaviors[0].value}};
    expect(await (await signed('card.action.trigger',incompatible)).json()).toMatchObject({toast:{type:'warning'}});
    expect((await detail()).approval.state).toBe('approved');
  }finally{releaseIntake.resolve();await runtime.close();db.close();}
});


it('acknowledges another intake while an ACP Worker is running and sends only explicit original-thread status',async()=>{
  const db=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},ownerToken='ad'.repeat(32);
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-main-worker-proof-')));
  const peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const executable=await realpath(process.execPath),release=Promise.withResolvers<void>();
  const telegram={installation:'split-fixture',user:'1855',chat:'-200022',topic:'40',bot:'samplebot',
    webhookSecret:'synthetic_received_token_only',statusToken:'12345678:synthetic_bearer_never_live'};
  const outbound=vi.fn();
  server.use(http.post('http://127.0.0.1:19103/bot'+telegram.statusToken+'/sendMessage',async({request})=>{
    outbound(await request.json());
    return HttpResponse.json({ok:true,result:{message_id:328,chat:{id:-200022},message_thread_id:40,
      reply_to_message:{message_id:327}}});
  }));
  const bind=vi.fn(async(_actor:typeof owner,task:{id:string})=>({agent:{executable,cwd:root,args:[peer,'main-worker-boundary',task.id+':start']},
    grant:{owner:owner.actor,workspace:'fixture',root},current:()=>true}));
  const runtime=createRuntimeApp({db,owner,ownerToken,driverId:'local-acp',telegram,hooks:{bind,onText(){},
    async reconcileResult(_task,result){
      if(result.stopReason==='end_turn'){await release.promise;return {state:'succeeded',summary:'confirmed fixture outcome'};}
    }}});
  const ledger=new SqliteRuntimeLedger(db),base='/v1/runtime/tasks';
  const headers={authorization:'Bearer rundo-owner-'+ownerToken,'content-type':'application/json'};
  const post=(path:string,body:object)=>runtime.app.request(path,{method:'POST',headers,body:JSON.stringify(body)});
  const get=(path:string)=>runtime.app.request(path,{headers});
  let running:Promise<number>|undefined;
  try{
    const text='/rundo@samplebot synthetic approved text';
    const signal=await runtime.app.request('/v1/runtime/channels/telegram/events',{
      method:'POST',headers:{'x-telegram-bot-api-secret-token':telegram.webhookSecret},body:JSON.stringify({
        update_id:1234,message:{message_id:327,chat:{id:-200022,type:'supergroup'},from:{id:1855,is_bot:false},
          message_thread_id:40,text,entities:[{offset:0,length:'/rundo@samplebot'.length,type:'bot_command'}]},
      })});
    expect(signal.status).toBe(200);
    const {items}=await (await get(base)).json() as {items:{id:string}[]};
    expect(items).toHaveLength(1);
    const id=items[0].id,approval=ledger.get(owner,id)?.approval;
    if(!approval)throw Error('expected signed intake approval');
    expect((await post(base+'/'+id+'/approval',{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'})).ok).toBe(true);
    await vi.waitFor(async()=>{
      running=runtime.pump();void running.catch(()=>{});
      expect(ledger.get(owner,id)?.state).toBe('running');
      expect(await (await get(base+'/'+id+'/output?after=0')).text()).toContain('fixture output');
    },{timeout:3500,interval:40});
    const messageId=randomUUID();
    const separate=await post(base,{messageId,text:'second independently approved Web task'});
    expect(separate.status).toBe(201);
    const {task:second}=await separate.json() as {task:{id:string;state:string}};
    expect(second.id).not.toBe(id);
    expect(second.state).toBe('queued');
    expect(ledger.get(owner,id)?.state).toBe('running');
    expect(await (await get(base+'/'+second.id+'/output?after=0')).json()).toEqual({chunks:[],nextAfter:0});
    const [main,worker]=await Promise.all([(await get(base+'/'+id)).text(),(await get(base+'/'+id+'/output?after=0')).text()]);
    expect(main).not.toMatch(/fixture output|synthetic private thought marker|fixture sensitive text/);
    expect(worker).toContain('fixture output');
    expect(worker).not.toMatch(/synthetic private thought marker|fixture sensitive text/);
    expect(bind).toHaveBeenCalledTimes(1);
    expect(outbound).not.toHaveBeenCalled();
    release.resolve();
    await vi.waitFor(async()=>{
      running=runtime.pump();void running.catch(()=>{});
      expect(ledger.get(owner,id)?.state).toBe('succeeded');
    },{timeout:3500,interval:40});
    expect(outbound).not.toHaveBeenCalled();
    expect((await post(base+'/'+id+'/send-status',{state:'succeeded'})).status).toBe(200);
    expect(outbound).toHaveBeenCalledExactlyOnceWith({
      chat_id:-200022,message_thread_id:40,reply_parameters:{message_id:327,allow_sending_without_reply:false},
      text:'Rundo 任务 '+id+'：已完成。',
    });
    expect((await post(base+'/'+id+'/send-status',{state:'succeeded'})).status).toBe(409);
  }finally{
    release.resolve();try{await running;}finally{await runtime.close();db.close();await rm(root,{recursive:true,force:true});}
  }
},12000);

it('acknowledges an opted-in Telegram intake without waiting for sender or executor, once per original task',async()=>{
  const owner={tenant:'fixture',actor:'owner'},token='bf'.repeat(32),db=new DatabaseSync(':memory:');
  const telegram={installation:'intake-receipt',user:'1855',chat:'-200022',topic:'40',bot:'samplebot',
    webhookSecret:'synthetic_intake_token_only',statusToken:'12345678:synthetic_intake_never_live',
    statusCardUrl:workspaceUrl,intakeReceipt:true};
  const release=Promise.withResolvers<void>(),sendSeen=Promise.withResolvers<void>(),observed=vi.fn();
  const bind=vi.fn(async()=>undefined);
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',telegram,
    localExecutionAvailable:()=>false,hooks:{bind,onText(){}}});
  server.use(http.post('http://127.0.0.1:19103/bot'+telegram.statusToken+'/sendMessage',async({request})=>{
    observed(await request.json());
    sendSeen.resolve();
    await release.promise;
    // No confirmation of the correct topic; mark the outcome uncertain and do not retry.
    return HttpResponse.json({ok:true,result:{message_id:328,chat:{id:-200022},
      message_thread_id:41,reply_to_message:{message_id:327}}});
  }));
  const command='/rundo@samplebot';
  const event={update_id:31001,message:{message_id:327,chat:{id:-200022,type:'supergroup'},from:{id:1855,is_bot:false},
    message_thread_id:40,text:command+' private synthetic prompt',entities:[{offset:0,length:command.length,type:'bot_command'}]}};
  const send=(secret=telegram.webhookSecret)=>runtime.app.request('/v1/runtime/channels/telegram/events',{
    method:'POST',body:JSON.stringify(event),headers:{'x-telegram-bot-api-secret-token':secret}});
  try{
    expect((await send('invalid-secret')).status).toBe(401);
    expect((await send()).status).toBe(200);
    expect(observed).not.toHaveBeenCalled();
    expect(await runtime.pump()).toBe(0);
    await sendSeen.promise;
    expect((await send()).status).toBe(200);
    expect(await runtime.pump()).toBe(0);
    const rows=db.prepare('SELECT id,state FROM runtime_tasks').all();
    expect(rows).toHaveLength(1);
    expect(rows[0].state).toBe('queued');
    expect(observed).toHaveBeenCalledExactlyOnceWith({
      chat_id:-200022,message_thread_id:40,reply_parameters:{message_id:327,allow_sending_without_reply:false},
      text:'Rundo 任务 '+rows[0].id+'：已接单，需审批才会执行。接单时所选本机执行器不可用。请在 Rundo 工作台检查 Agent 接入。',
      reply_markup:{inline_keyboard:[[{text:'打开 Rundo 工作台',url:workspaceUrl}]]},
    });
    expect(bind).not.toHaveBeenCalled();
    release.resolve();
    await vi.waitFor(()=>expect(db.prepare('SELECT state FROM runtime_intake_receipts').get()).toMatchObject({state:'review'}));
    expect(await runtime.pump()).toBe(0);
    expect(observed).toHaveBeenCalledTimes(1);
  }finally{release.resolve();await runtime.close();db.close();}
});

it('does not send an intake receipt after rebinding the installation to another chat',()=>{
  const statusToken='12345678:synthetic_rebind_never_live';
  const sender=channelStatusSender({telegram:{installation:'intake-receipt',user:'1855',chat:'-200099',topic:'40',
    bot:'samplebot',webhookSecret:'synthetic_intake_token_only',statusToken,intakeReceipt:true}});
  expect(()=>sender!.sendIntake({id:'original-task',tenant:'fixture',channel:'telegram',
    installation:'telegram-live-intake-receipt',thread:'-200022:40:327',availability:'accepted'})).toThrow();
});

it('offers Feishu rollback review once in the verified original thread and never applies from a message',async()=>{
  const db=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},ownerToken='72'.repeat(32);
  const feishu={installation:'fixture-git-review',app:'cli_fixture',tenant:'tenant_fixture',threadRollback:true,
    user:'ou_owner',bot:'ou_bot',chat:'oc_git_review',encryptKey:'synthetic-encrypt-key',
    verificationToken:'synthetic-verify-key',statusToken:'synthetic_rollback_status_token',statusCardUrl:workspaceUrl};
  const actualRollback=vi.fn((_who:unknown,id:string,confirmation?:string)=>({
    taskId:id,status:confirmation?'applied':'preview',files:['fixture.txt'],confirmation:'e'.repeat(64),
  }));
  const runtime=createRuntimeApp({db,owner,ownerToken,driverId:'local-acp',feishu,rollback:actualRollback,
    hooks:{async bind(){return undefined;},onText(){}}});
  const ledger=new SqliteRuntimeLedger(db),authorization='Bearer rundo-owner-'+ownerToken;
  const api=(path:string,body?:object,auth=authorization)=>runtime.app.request('/v1/runtime/tasks'+path,{
    method:body?'POST':'GET',headers:{authorization:auth,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
  const observed=vi.fn();
  server.use(http.post('http://127.0.0.1:19102/open-apis/im/v1/messages/:root/reply',async({params,request})=>{
    observed(params.root,await request.json());
    return HttpResponse.json({code:0,data:{message_id:'om_rollback_receipt',root_id:params.root==='om_uncertain'?'om_wrong':params.root}});
  }));
  const send=(n:number,text:string,root:string,user=feishu.user,signed=true)=> {
    const event={schema:'2.0',header:{token:feishu.verificationToken,app_id:feishu.app,tenant_key:feishu.tenant,
      event_id:'ev_git_review_'+n,event_type:'im.message.receive_v1'},
      event:{sender:{sender_type:'user',sender_id:{open_id:user}},
        message:{message_id:'om_review_'+n,chat_id:feishu.chat,chat_type:'p2p',root_id:root,parent_id:root,
          message_type:'text',content:JSON.stringify({text})}}};
    const iv=Buffer.alloc(16,n),cipher=createCipheriv('aes-256-cbc',createHash('sha256').update(feishu.encryptKey).digest(),iv);
    const body=JSON.stringify({encrypt:Buffer.concat([iv,cipher.update(JSON.stringify(event)),cipher.final()]).toString('base64')});
    const timestamp=String(Math.trunc(Date.now()/1000)),nonce='fixture-'+n;
    const signature=createHash('sha256').update(timestamp+nonce+feishu.encryptKey).update(body).digest('hex');
    return runtime.app.request('/v1/runtime/channels/feishu/events',{method:'POST',body,
      headers:{'x-lark-request-timestamp':timestamp,'x-lark-request-nonce':nonce,'x-lark-signature':signed?signature:'0'.repeat(64)}});
  };
  function row(thread:string,done=true){
    const {task}=ledger.receive(owner,{channel:'feishu',installation:'feishu-live-'+feishu.installation,
      thread:feishu.chat+':'+thread,messageId:'fixture-'+thread,text:'never-send-workspace-content'},'local-acp');
    if(done){
      const approval=task.approval!;
      ledger.decideApproval(owner,task.id,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});
      ledger.begin(owner,task.id);ledger.attach(owner,task.id,'fixture-run');
      ledger.finish(owner,task.id,'fixture-run',{state:'succeeded',summary:'never-send-result'});
    }
    return task.id;
  }
  try{
    const task=row('om_origin'),pending=row('om_pending',false),uncertain=row('om_uncertain');
    const command='/rollback '+task;
    expect((await api('/'+task+'/rollback/preview',{})).status).toBe(404);
    expect((await send(1,command,'om_origin',feishu.user,false)).status).toBe(401);
    for(const result of [await send(2,command,'om_other'),await send(3,command,'om_origin','ou_other'),
      await send(4,'/rollback '+pending,'om_pending'),await send(5,'/rollback malformed','om_origin')])
      expect(await result.json()).toEqual({ok:true});
    expect(observed).not.toHaveBeenCalled();expect(actualRollback).not.toHaveBeenCalled();
    expect((await runtime.app.request('/v1/runtime/tasks/operator-controls',{method:'PUT',headers:{authorization},
      body:JSON.stringify({pauseStarts:false,pausedChannels:['feishu'],revision:0})})).status).toBe(200);
    expect((await send(6,command,'om_origin')).status).toBe(200);
    expect(observed).not.toHaveBeenCalled();
    expect((await runtime.app.request('/v1/runtime/tasks/operator-controls',{method:'PUT',headers:{authorization},
      body:JSON.stringify({pauseStarts:false,pausedChannels:[],revision:1})})).status).toBe(200);
    for(const response of await Promise.all([send(7,command,'om_origin'),send(8,command,'om_origin')]))
      expect(await response.json()).toEqual({ok:true});
    expect(observed).toHaveBeenCalledTimes(1);
    expect(observed.mock.calls[0]?.[0]).toBe('om_origin');
    const card=observed.mock.calls[0]?.[1];
    expect(card).toMatchObject({msg_type:'interactive',reply_in_thread:true});
    expect(card.content).toContain(workspaceUrl+'#rundo-task='+task);
    expect(card.content).not.toMatch(/never-send|callback|confirmation|fixture\.txt/);
    expect(actualRollback).not.toHaveBeenCalled();
    expect((await api('/'+task+'/rollback/preview',{},'wrong')).status).toBe(401);
    expect((await (await api('/'+task)).json())).toMatchObject({task:{rollbackReview:true}});
    const preview=async(origin:string,fetchSite:string)=>runtime.app.request(baseRollback(),{method:'POST',body:'{}',
      headers:{authorization,'content-type':'application/json',origin,'sec-fetch-site':fetchSite,'x-forwarded-host':'wrong.example'}});
    function baseRollback(){return '/v1/runtime/tasks/'+task+'/rollback/preview';}
    expect((await preview('https://wrong.example','same-origin')).status).toBe(403);
    expect((await preview('https://rundo.example.test','cross-site')).status).toBe(403);
    expect((await (await preview('https://rundo.example.test','same-origin')).json())).toEqual({files:['fixture.txt'],confirmation:'e'.repeat(64)});
    expect(actualRollback).toHaveBeenCalledTimes(1);
    expect(actualRollback).toHaveBeenLastCalledWith(owner,task,undefined);
    for(const n of [9,10])expect(await (await send(n,'/rollback '+uncertain,'om_uncertain')).json()).toEqual({ok:true});
    expect(observed).toHaveBeenCalledTimes(2);
    expect((await api('/'+uncertain+'/rollback/preview',{})).status).toBe(404);
    expect((await (await api('')).json() as {items:unknown[]}).items).toHaveLength(3);
  }finally{await runtime.close();db.close();}
});

it('does not send or reserve old channel receipts after an installation is rebound',async()=>{
  const db=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},token='ef'.repeat(32);
  const feishu={installation:'rebound',app:'cli_fixture',tenant:'tenant_fixture',user:'ou_owner',bot:'ou_bot',
    chat:'oc_new',encryptKey:'fixture-encryption-key',verificationToken:'fixture-verification',
    statusToken:'fixture_feishu_status_not_a_real_token',statusCardUrl:workspaceUrl};
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',feishu,hooks:{
    async bind(){return undefined;},onText(){},
  }});
  const ledger=new SqliteRuntimeLedger(db),base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+token};
  const network=vi.fn();
  server.use(http.post('http://127.0.0.1:19102/open-apis/im/v1/messages/om_old_root/reply',()=>{
    network();return HttpResponse.json({code:0,data:{root_id:'om_old_root'}});
  }));
  try{
    const old=(messageId:string)=>ledger.receive(owner,{channel:'feishu',installation:'feishu-live-rebound',
      thread:'oc_old:om_old_root',messageId,text:'old bound task'},'local-acp').task;
    const completed=old('old-finish'),pending=old('old-approval'),gate=completed.approval!;
    ledger.decideApproval(owner,completed.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    expect(ledger.begin(owner,completed.id)).toBe(true);
    ledger.attach(owner,completed.id,'old-run');
    ledger.finish(owner,completed.id,'old-run',{state:'succeeded',summary:'private'});
    const post=(id:string,method:string,body:object)=>runtime.app.request(base+'/'+id+'/'+method,{
      method:'POST',headers,body:JSON.stringify(body),
    });
    const detail=async(id:string)=>(await runtime.app.request(base+'/'+id,{headers})).json();
    expect(await detail(completed.id)).not.toHaveProperty('statusDelivery');
    expect(await detail(pending.id)).not.toHaveProperty('approvalNotice');
    expect((await post(completed.id,'send-status',{state:'succeeded'})).status).toBe(404);
    expect((await post(pending.id,'send-approval-notice',{approvalId:pending.approval!.id,
      actionDigest:pending.approval!.actionDigest})).status).toBe(404);
    expect(network).not.toHaveBeenCalled();
  }finally{await runtime.close();db.close();}
});
