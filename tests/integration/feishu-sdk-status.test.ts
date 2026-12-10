import {DatabaseSync} from 'node:sqlite';
import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {afterAll,afterEach,beforeAll,expect,it,vi} from 'vitest';
import {channelStatusSender} from '../../apps/server/src/gateway/channel-status.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {mapFixtureOrigins} from '../helpers/msw-loopback.ts';

const recipient='http://127.0.0.1:19152';
const root='om_sdk_original',chat='oc_bound';
const path='/open-apis/im/v1/messages/'+root+'/reply';
const credential='synthetic_preissued_tenant_token';
const registration={installation:'fixture',app:'cli_fixture',tenant:'tenant_fixture',user:'ou_sender',bot:'ou_bot',chat,
  encryptKey:'synthetic-encryption',verificationToken:'synthetic-verification',statusCardUrl:'https://rundo.example.test/'};
const server=setupServer();
let restore:()=>void;
beforeAll(()=>{
  server.listen({onUnhandledFrame:'error'});
  restore=mapFixtureOrigins(new Map([['https://open.feishu.cn',recipient]]));
});
afterEach(()=>server.resetHandlers());
afterAll(()=>{restore();server.close();});

function source(){
  const db=new DatabaseSync(':memory:');
  try{
    const ledger=new SqliteRuntimeLedger(db);
    const {task}=ledger.receive({tenant:'fixture',actor:'owner'},{channel:'feishu',installation:'feishu-live-fixture',
      thread:chat+':'+root,messageId:'sdk-intake',text:'private synthetic task input'},'local-acp');
    return {...task,state:'succeeded' as const,summary:'private synthetic worker output'};
  }finally{db.close();}
}
it('does not enable outbound delivery merely because an inbound installation exists',()=>{
  expect(channelStatusSender({feishu:registration})).toBeUndefined();
});

it.each(['ok','401','redirect','large body','malformed JSON','provider error','wrong child'] as const)(
  'uses the real SDK to attempt exactly one scoped reply, even on %s',async(outcome)=>{
    const sender=channelStatusSender({feishu:{...registration,statusToken:credential}})!;
    const calls=vi.fn();
    // Catch all paths/methods, not just the permitted one: token exchange, following redirects,
    // unapproved endpoints or implicit retries must not even appear on the fixture transport.
    server.use(http.all('*',async({request})=>{
      const raw=await request.text();
      let body:unknown;try{body=JSON.parse(raw);}catch{body=raw;}
      calls(request.url,request.method,request.headers.get('authorization'),body);
      if(request.url!==recipient+path||request.method!=='POST')return new HttpResponse(null,{status:500});
      if(outcome==='401')return HttpResponse.json({code:99991663},{status:401});
      if(outcome==='redirect')return HttpResponse.redirect(recipient+'/unexpected',307);
      if(outcome==='large body')return HttpResponse.json({code:0,data:{message_id:'om_new',root_id:root},extra:'x'.repeat(33_000)});
      if(outcome==='malformed JSON')return new HttpResponse('{',{headers:{'content-type':'application/json'}});
      return HttpResponse.json({code:outcome==='provider error'?99991663:0,
        data:{root_id:root,chat_id:chat,message_id:outcome==='wrong child'?root:'om_sdk_child'}});
    }));
    const task=source();
    await expect(sender.send({...task,thread:'oc_other:'+root})).rejects.toThrow('渠道状态发送未确认');
    expect(calls).not.toHaveBeenCalled();
    if(outcome==='ok')await expect(sender.send(task)).resolves.toBe('om_sdk_child');
    else await expect(sender.send(task)).rejects.toThrow('渠道状态发送未确认');
    expect(calls).toHaveBeenCalledExactlyOnceWith(recipient+path,'POST','Bearer '+credential,{
      msg_type:'interactive',reply_in_thread:true,content:expect.any(String),uuid:expect.stringMatching(/^[a-f0-9-]{36}$/),
    });
    expect(calls.mock.calls[0]![3].content).not.toContain('private synthetic');
  });
