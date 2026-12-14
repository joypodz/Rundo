import {createCipheriv,createHash,createHmac} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterAll,afterEach,beforeAll,expect,it,vi} from 'vitest';
import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {mapFixtureOrigins} from '../helpers/msw-loopback.ts';
import {directoryLab} from '../helpers/runtime-proof/directory.ts';

const server=setupServer();
const slackFixture='http://127.0.0.1:19101',feishuFixture='http://127.0.0.1:19102',telegramFixture='http://127.0.0.1:19103';
let restore:()=>void;
beforeAll(()=>{
  server.listen({onUnhandledFrame:'error'});
  restore=mapFixtureOrigins(new Map([
    ['https://slack.com',slackFixture],['https://open.feishu.cn',feishuFixture],['https://api.telegram.org',telegramFixture],
  ]));
});
afterEach(()=>server.resetHandlers());
afterAll(()=>{restore();server.close();});

it.each([true,false])('returns concurrent signed IM work to its original root, personal body allowed=%s',async direct=>{
  const lab=await directoryLab();
  const slack={team:'TEAM01',app:'APP01',user:'U001',bot:'UBOT1',channel:'CHAN01',signingSecret:'syntheticFixtureSecret1234',
    statusToken:'xoxb-synthetic-never-live',autoReply:'status' as const};
  const feishu={installation:'installed-feishu',app:'cli_fixture',tenant:'tenant_fixture',
    user:'ou_author',bot:'ou_bot',chat:'oc_room',encryptKey:'fixture-encrypt-key-no-account',verificationToken:'fixture-verification-no-account',
    statusToken:'fixture_feishu_status_not_a_real_token',autoReply:'answer' as const};
  const telegram={installation:'installed-telegram',user:'2345',chat:direct?'2345':'-1122',topic:direct?'0':'41',bot:'fixturebot',
    webhookSecret:'fixture_telegram_webhook_secret',statusToken:'12345678:synthetic_bearer_never_live',autoReply:'answer' as const};
  const peer=fileURLToPath(new URL('../helpers/runtime-proof/hold-peer.mjs',import.meta.url));
  const s=await lab.start({...lab.config,additionalAgents:undefined,agent:{...lab.config.agent,args:[peer,lab.dir]},slack,feishu,telegram});
  const stamp=String(Math.trunc(Date.now()/1000)),thread=stamp+'.000001',nonce='fixture-nonce';
  const send=(channel:string,body:string,headers:Record<string,string>)=>s.runtime.app.request('/v1/runtime/channels/'+channel+'/events',
    {method:'POST',body,headers:{...headers,'content-type':'application/json'}});
  const postSlack=()=>{
    const body=JSON.stringify({type:'event_callback',team_id:slack.team,api_app_id:slack.app,event_id:'EV00001',
      event:{type:'app_mention',user:slack.user,channel:slack.channel,ts:stamp+'.000002',thread_ts:thread,text:'<@UBOT1> Burst-0'}});
    const mac=createHmac('sha256',slack.signingSecret).update('v0:'+stamp+':'+body).digest('hex');
    return send('slack',body,{'x-slack-request-timestamp':stamp,'x-slack-signature':'v0='+mac});
  };
  const postFeishu=()=>{
    const envelope={schema:'2.0',header:{token:feishu.verificationToken,app_id:feishu.app,tenant_key:feishu.tenant,
      event_id:'ev_receive',event_type:'im.message.receive_v1'},
      event:{sender:{sender_type:'user',sender_id:{open_id:feishu.user}},
        message:{message_id:'om_event',root_id:'om_start',chat_id:feishu.chat,chat_type:direct?'p2p':'group',message_type:'text',
          mentions:direct?[]:[{key:'@_user_1',id:{open_id:feishu.bot}}],content:JSON.stringify({text:direct?'Burst-1':'@_user_1 Burst-1'})}}};
    const key=createHash('sha256').update(feishu.encryptKey).digest(),iv=Buffer.alloc(16,9);
    const cipher=createCipheriv('aes-256-cbc',key,iv);
    const encrypt=Buffer.concat([iv,cipher.update(JSON.stringify(envelope)),cipher.final()]).toString('base64');
    const body=JSON.stringify({encrypt}),signature=createHash('sha256').update(stamp+nonce+feishu.encryptKey).update(body).digest('hex');
    return send('feishu',body,{'x-lark-request-timestamp':stamp,'x-lark-request-nonce':nonce,'x-lark-signature':signature});
  };
  const postTelegram=()=>{
    const cmd=direct?'/rundo':'/rundo@fixturebot',chat={id:Number(telegram.chat),type:direct?'private':'supergroup'};
    const topic=direct?{}:{message_thread_id:Number(telegram.topic)};
    return send('telegram',JSON.stringify({update_id:1234,message:{message_id:726,chat,from:{id:2345,is_bot:false},...topic,
      text:cmd+' Burst-2',entities:[{offset:0,length:cmd.length,type:'bot_command'}],reply_to_message:{message_id:724,chat,...topic}}}),
      {'x-telegram-bot-api-secret-token':telegram.webhookSecret});
  };
  const observed:{channel:string;body:unknown}[]=[];
  server.use(http.post(slackFixture+'/api/chat.postMessage',async({request})=>{
    observed.push({channel:'slack',body:await request.json()});
    return HttpResponse.json({ok:true,channel:slack.channel,ts:stamp+'.000003',message:{thread_ts:thread}});
  }),http.post(feishuFixture+'/open-apis/im/v1/messages/om_start/reply',async({request})=>{
    observed.push({channel:'feishu',body:await request.json()});
    return HttpResponse.json({code:0,data:{root_id:'om_start',message_id:'om_fresh',chat_id:feishu.chat}});
  }),http.post(telegramFixture+'/bot'+telegram.statusToken+'/sendMessage',async({request})=>{
    observed.push({channel:'telegram',body:await request.json()});
    return HttpResponse.json({ok:true,result:{message_id:727,chat:{id:Number(telegram.chat)},
      ...(!direct?{message_thread_id:41}:{}),reply_to_message:{message_id:724}}});
  }));
  try{
    for(const sendEvent of [postSlack,postFeishu,postTelegram]){
      expect((await sendEvent()).status).toBe(200);
      expect((await sendEvent()).status).toBe(200);
    }
    const {items}=await s.get('/origins?lane=attention');
    expect(items).toHaveLength(3);
    for(const source of ['feishu','telegram','slack']){
      const selected=await s.get('/origins?lane=attention&source='+source);
      expect(selected.items).toEqual(items.filter((item:{source:string})=>item.source===source));
    }
    for(const source of ['dingtalk','web','other'])expect((await s.call('/origins?lane=attention&source='+source)).status).toBe(400);
    expect(observed).toHaveLength(0);
    expect((await s.get('?view=chat')).items).toEqual([]);
    for(const item of items){
      expect(item.mode).toBe(direct&&item.source!=='slack'?'answer':'status');
      expect((await s.approve(item.id)).status).toBe(200);
    }
    await s.runtime.pump();
    for(const i of [2,0,1])await writeFile(join(lab.dir,'release-'+i),'ok');
    await vi.waitFor(async()=>{
      const page=await s.get('/origins?lane=history');
      expect(page.items).toHaveLength(3);
      for(const item of page.items)expect(item.delivered).toBe(item.mode);
    },{timeout:7000});
    const out=(name:string)=>observed.find(p=>p.channel===name)?.body;
    expect(out('slack')).toMatchObject({channel:slack.channel,thread_ts:thread,mrkdwn:false,text:expect.stringContaining('已完成')});
    expect(out('feishu')).toMatchObject({msg_type:'text',reply_in_thread:true,
      content:direct?JSON.stringify({text:'回复 1'}):expect.stringContaining('已完成')});
    expect(out('telegram')).toEqual({chat_id:Number(telegram.chat),reply_parameters:{message_id:724,allow_sending_without_reply:false},
      ...direct?{text:'回复 2',link_preview_options:{is_disabled:true}}:{text:expect.stringContaining('已完成'),message_thread_id:41}});
    expect(JSON.stringify(observed)).not.toMatch(/Burst|回复 0|synthetic|fixture|cmdline|actionDigest|authorization/);
    if(!direct)expect(JSON.stringify(observed)).not.toContain('回复');
    for(const item of items)expect((await s.call('/'+item.id+'/send-status',{state:'succeeded'})).status).toBe(409);
    await s.runtime.pump();
    expect(observed).toHaveLength(3);
  }finally{await s.close();await lab.close();}
},15000);
