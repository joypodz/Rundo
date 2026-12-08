import {createCipheriv,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime-app.ts';

it('keeps verified encrypted Feishu and secret-scoped Telegram ingress in the owner approval lane',async()=>{
  const db=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},token='ac'.repeat(32);
  const feishu={installation:'installed-feishu',app:'cli_fixture',tenant:'tenant_fixture',
    user:'ou_author',bot:'ou_bot',chat:'oc_room',encryptKey:'fixture-encrypt-key-no-account',verificationToken:'fixture-verification-no-account'};
  const telegram={installation:'installed-telegram',user:'2345',chat:'-1122',topic:'41',bot:'fixturebot',webhookSecret:'fixture_telegram_webhook_secret'};
  const bind=vi.fn(async()=>undefined);
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',feishu,telegram,hooks:{bind,onText(){}}});
  const app=runtime.app,base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+token};
  const timestamp=String(Math.trunc(Date.now()/1000)),nonce='fixture-nonce';
  const envelope={schema:'2.0',header:{token:feishu.verificationToken,app_id:feishu.app,tenant_key:feishu.tenant,
    event_id:'ev_receive',event_type:'im.message.receive_v1'},
    event:{sender:{sender_type:'user',sender_id:{open_id:feishu.user}},
      message:{message_id:'om_event',chat_id:feishu.chat,chat_type:'p2p',message_type:'text',content:JSON.stringify({text:'fixture Feishu request'})}}};
  const rawFeishu=(value:object,signatureMode:'valid'|'invalid'|'absent'|'partial'='valid')=>{
    const key=createHash('sha256').update(feishu.encryptKey).digest(),iv=Buffer.alloc(16,9);
    const cipher=createCipheriv('aes-256-cbc',key,iv);
    const encrypt=Buffer.concat([iv,cipher.update(JSON.stringify(value)),cipher.final()]).toString('base64');
    const body=JSON.stringify({encrypt}),signature=createHash('sha256').update(timestamp+nonce+feishu.encryptKey).update(body).digest('hex');
    return app.request('/v1/runtime/channels/feishu/events',{method:'POST',body,
      headers:signatureMode==='absent'?{}:signatureMode==='partial'?{'x-lark-request-timestamp':timestamp}:
        {'x-lark-request-timestamp':timestamp,'x-lark-request-nonce':nonce,'x-lark-signature':signatureMode==='valid'?signature:'0'.repeat(64)}});
  };
  const command='/rundo@fixturebot';
  const update={update_id:1234,message:{message_id:726,chat:{id:-1122,type:'supergroup'},from:{id:2345,is_bot:false},
    message_thread_id:41,text:command+' fixture Telegram request',entities:[{offset:0,length:command.length,type:'bot_command'}]}};
  const rawTelegram=(value:object,secret=telegram.webhookSecret)=>app.request('/v1/runtime/channels/telegram/events',{
    method:'POST',body:JSON.stringify(value),headers:{'x-telegram-bot-api-secret-token':secret}});
  try{
    expect((await rawFeishu(envelope,'invalid')).status).toBe(401);
    expect((await rawTelegram(update,'wrong token')).status).toBe(401);
    const setup={type:'url_verification',token:feishu.verificationToken,challenge:'fixture'};
    expect(await (await rawFeishu(setup,'absent')).json()).toEqual({challenge:'fixture'});
    expect(await (await rawFeishu(setup)).json()).toEqual({challenge:'fixture'});
    expect((await rawFeishu(setup,'partial')).status).toBe(401);
    expect((await rawFeishu(setup,'invalid')).status).toBe(401);
    expect((await rawFeishu({...setup,token:'wrong'},'absent')).status).toBe(401);
    expect((await rawFeishu(envelope,'absent')).status).toBe(401);
    expect((await rawFeishu({...setup,event:envelope},'absent')).status).toBe(401);
    expect((await app.request('/v1/runtime/channels/feishu/events',{method:'POST',body:JSON.stringify(setup)})).status).toBe(401);
    expect((await rawTelegram({...update,message:{...update.message,message_thread_id:99}})).status).toBe(200);
    expect(await (await app.request(base,{headers})).json()).toEqual({items:[]});
    for(let i=0;i<2;i++){
      expect((await rawTelegram(update)).status).toBe(200);
      expect((await rawFeishu(envelope)).status).toBe(200);
    }
    const {items}=await (await app.request(base,{headers})).json() as {items:{id:string;source:string;attention:string}[]};
    expect(items.map(item=>[item.source,item.attention]).sort()).toEqual([['feishu','task'],['telegram','task']]);
    const chosen=items.find(item=>item.source==='feishu')!;
    const details=await (await app.request(base+'/'+chosen.id,{headers})).json();
    expect(details).toMatchObject({task:{externalRequest:{source:'feishu',text:'fixture Feishu request'}}});
    expect(await runtime.pump()).toBe(0);
    expect(bind).not.toHaveBeenCalled();
  }finally{await runtime.close();db.close();}
});

it.each([true,false])('reserves Feishu /stop and honors only an enabled original-thread request (%s)',async threadStop=>{
  const db=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},token='af'.repeat(32);
  const feishu={installation:'fixture-stop',app:'cli_fixture',tenant:'tenant_fixture',threadStop,
    user:'ou_owner',bot:'ou_bot',chat:'oc_room',encryptKey:'synthetic-encrypt-key',verificationToken:'synthetic-verify-key'};
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',feishu,hooks:{async bind(){return undefined;},onText(){}}});
  const headers={authorization:'Bearer rundo-owner-'+token},base='/v1/runtime/tasks';
  const send=(n:number,text:string,root?:string,user=feishu.user,signed=true,chat=feishu.chat)=>{
    const event={schema:'2.0',header:{token:feishu.verificationToken,app_id:feishu.app,tenant_key:feishu.tenant,
      event_id:'ev_stop_'+n,event_type:'im.message.receive_v1'},
      event:{sender:{sender_type:'user',sender_id:{open_id:user}},
        message:{message_id:'om_message_'+n,chat_id:chat,chat_type:'p2p',root_id:root,parent_id:root,
          message_type:'text',content:JSON.stringify({text})}}};
    const iv=Buffer.alloc(16,n),cipher=createCipheriv('aes-256-cbc',createHash('sha256').update(feishu.encryptKey).digest(),iv);
    const body=JSON.stringify({encrypt:Buffer.concat([iv,cipher.update(JSON.stringify(event)),cipher.final()]).toString('base64')});
    const timestamp=String(Math.trunc(Date.now()/1000)),nonce='fixture-stop-'+n;
    const signature=createHash('sha256').update(timestamp+nonce+feishu.encryptKey).update(body).digest('hex');
    return runtime.app.request('/v1/runtime/channels/feishu/events',{method:'POST',body,
      headers:{'x-lark-request-timestamp':timestamp,'x-lark-request-nonce':nonce,'x-lark-signature':signed?signature:'0'.repeat(64)}});
  };
  const items=async()=>((await (await runtime.app.request(base,{headers})).json()) as {items:{id:string}[]}).items;
  const state=async(id:string)=>((await (await runtime.app.request(base+'/'+id,{headers})).json()) as {task:{state:string}}).task.state;
  try{
    expect((await send(1,'synthetic input')).status).toBe(200);
    const [{id}]=await items();
    const command='/stop '+id;
    expect((await send(2,command,'om_message_1',feishu.user,false)).status).toBe(401);
    for(const reply of [
      await send(3,command,'om_message_1','ou_other'),
      await send(4,command,'om_another_thread'),
      await send(5,'/stop invalid','om_message_1'),
      await send(6,command),
      await send(7,command,'om_message_1',feishu.user,true,'oc_elsewhere'),
    ])expect(await reply.json()).toEqual({ok:true});
    expect(await items()).toHaveLength(1);
    expect(await state(id)).toBe('queued');
    const setPaused=async(pausedChannels:string[],revision:number)=>runtime.app.request(base+'/operator-controls',{
      method:'PUT',headers:{...headers,'content-type':'application/json'},body:JSON.stringify({pauseStarts:false,pausedChannels,revision}),
    });
    expect((await setPaused(['feishu'],0)).status).toBe(200);
    expect(await (await send(8,command,'om_message_1')).json()).toEqual({ok:true});
    expect(await state(id)).toBe('queued');
    expect((await setPaused([],1)).status).toBe(200);
    for(let i=0;i<2;i++)expect(await (await send(9,command,'om_message_1')).json()).toEqual({ok:true});
    expect(await items()).toHaveLength(1);
    expect(await state(id)).toBe(threadStop?'cancelled':'queued');
  }finally{await runtime.close();db.close();}
});
