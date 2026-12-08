import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {afterAll,beforeAll,expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime-app.ts';
import {channelStatusSender} from '../../apps/server/src/runtime-channel-status.ts';
import {RuntimeStatusCardUrl} from '../../apps/server/src/runtime-status-card-url.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime-ledger.ts';

const server=setupServer();
beforeAll(()=>server.listen({onUnhandledFrame:'error'}));
afterAll(()=>server.close());

const workspaceUrl='https://rundo.example.test/';
it.each([false,true])('sends only an owner-requested Telegram status to the original topic (card=%s)',async(card)=>{
  const owner={tenant:'fixture',actor:'owner'},token='af'.repeat(32),db=new DatabaseSync(':memory:');
  const telegram={installation:'operator-binding',user:'1855',chat:'-200022',topic:'40',bot:'samplebot',
    webhookSecret:'synthetic_received_token_only',statusToken:'12345678:synthetic_bearer_never_live',...(card?{statusCardUrl:workspaceUrl}:{})};
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',telegram,hooks:{async bind(){return undefined;},onText(){}}});
  const ledger=new SqliteRuntimeLedger(db),base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+token};
  const observed=vi.fn(),command='/rundo@samplebot';
  let wrongThread=false;
  server.use(http.post('https://api.telegram.org/bot'+telegram.statusToken+'/sendMessage',async({request})=>{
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
      const {task}=ledger.receive(identity,{channel,installation:'fixture',thread,messageId:'fixture-intake-channel',text:'never-send-prompt'},'local-acp');
      return {...task,state:'failed' as const,summary:'never-send-summary'};
    }
    const slack=task('slack','C123:'+slackThread),feishu=task('feishu','oc_fixture:'+messageId);
    const slackBody=vi.fn(),feishuBody=vi.fn();
    let matching=true;
    server.use(http.post('https://slack.com/api/chat.postMessage',async({request})=>{
      slackBody(request.headers.get('authorization'),await request.json());
      return HttpResponse.json({ok:true,channel:'C123',ts:'1700000000.000010',message:{thread_ts:matching?slackThread:'1700000000.000099'}});
    }),http.post('https://open.feishu.cn/open-apis/im/v1/messages/'+messageId+'/reply',async({request})=>{
      feishuBody(request.headers.get('authorization'),await request.json());
      return HttpResponse.json({code:0,data:{root_id:matching?messageId:'om_other'}});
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
  server.use(http.post('https://api.telegram.org/bot'+telegram.statusToken+'/sendMessage',async({request})=>{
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
