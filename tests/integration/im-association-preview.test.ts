import {proveImAssociationBrowser} from '../helpers/web/im-association-browser.ts';
import {createCipheriv,createHash,createHmac} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';

it('allows only the private owner to preview explicitly labeled fresh, signed Slack and Feishu roots; no message or approval is copied',async()=>{
  const db=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},token='ae'.repeat(32);
  const slack={team:'TEAM',app:'APP',channel:'CHAN',user:'USER',bot:'UBOT',signingSecret:'syntheticSigningKeyOnly',associationWorkspace:'work'};
  const feishu={installation:'fixture',app:'cli_fixture',tenant:'tn_fixture',user:'ou_owner',bot:'ou_bot',chat:'oc_local',associationWorkspace:'work',
    encryptKey:'synthetic-encryption-only',verificationToken:'synthetic-verify-only'};
  const bind=vi.fn(async()=>undefined),launch=(scope='work')=>createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',
    orchestration:{workspace:scope},slack,feishu,hooks:{bind,onText(){}}});
  let r=launch();
  const base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'};
  const marker='[rundo-review WEB-17 fix 登录 cookie refresh]\n';
  const preview=async(id:string)=>await (await r.app.request(base+'/'+id+'/im-association-preview',{headers})).json();
  const now=String(Math.floor(Date.now()/1000)),nonce='fixture';
  function postSlack(n:number,text:string,valid=true,thread?:string){
    const body=JSON.stringify({type:'event_callback',team_id:slack.team,api_app_id:slack.app,event_id:'EV'+n,event:{
      type:'app_mention',user:slack.user,channel:slack.channel,thread_ts:thread,ts:now+'.'+String(n).padStart(6,'0'),text:'<@UBOT> '+text}});
    const sig='v0='+createHmac('sha256',slack.signingSecret).update('v0:'+now+':'+body).digest('hex');
    return r.app.request('/v1/runtime/channels/slack/events',{method:'POST',body,headers:{'x-slack-request-timestamp':now,
      'x-slack-signature':valid?sig:'v0='+'0'.repeat(64)}});
  }
  function postFeishu(n:number,text:string,opt:{actor?:string;mention?:boolean;root?:string;sign?:boolean}={}){
    const event={schema:'2.0',header:{token:feishu.verificationToken,app_id:feishu.app,tenant_key:feishu.tenant,event_id:'ev_'+n,event_type:'im.message.receive_v1'},
      event:{sender:{sender_type:'user',sender_id:{open_id:opt.actor??feishu.user}},message:{message_id:'om_message_'+n,chat_id:feishu.chat,chat_type:'group',
        root_id:opt.root,parent_id:opt.root,mentions:opt.mention===false?[]:[{key:'@_user_1',id:{open_id:feishu.bot}}],message_type:'text',
        content:JSON.stringify({text:opt.mention===false?text:'@_user_1 '+text})}}};
    const iv=Buffer.alloc(16,8),cipher=createCipheriv('aes-256-cbc',createHash('sha256').update(feishu.encryptKey).digest(),iv);
    const body=JSON.stringify({encrypt:Buffer.concat([iv,cipher.update(JSON.stringify(event)),cipher.final()]).toString('base64')});
    const sig=createHash('sha256').update(now+nonce+feishu.encryptKey).update(body).digest('hex');
    return r.app.request('/v1/runtime/channels/feishu/events',{method:'POST',body,headers:{'x-lark-request-timestamp':now,'x-lark-request-nonce':nonce,
      'x-lark-signature':opt.sign===false?'0'.repeat(64):sig}});
  }
  const id=(message:string)=>String(db.prepare('SELECT id FROM runtime_tasks WHERE message_id=?').get(message)?.id);
  const pause=(revision:number,pausedChannels:string[])=>r.app.request(base+'/operator-controls',{method:'PUT',headers,
    body:JSON.stringify({revision,pausedChannels,pauseStarts:false})});
  try{
    expect((await (await r.app.request(base+'/features',{headers})).json())).toMatchObject({imAssociationPreview:true});
    expect((await postSlack(10,marker+'private Slack prompt',false)).status).toBe(401);
    expect((await postSlack(10,marker+'private Slack prompt')).status).toBe(200);
    const src=id('EV10');
    expect((await r.app.request(base+'/'+src+'/im-association-preview')).status).toBe(401);
    expect((await postFeishu(11,marker+'unsigned',{sign:false})).status).toBe(401);
    await postFeishu(12,marker+'not directed to bot',{mention:false});
    await postFeishu(13,marker+'not owner',{actor:'ou_other'});
    await postFeishu(14,marker+'reply to another root',{root:'om_existing'});
    await postFeishu(15,'unmarked plain unrelated task');
    await postFeishu(16,marker.replace('WEB-17','APP-17')+'different project issue');
    expect(await preview(src)).toEqual({candidate:null});
    await postFeishu(17,marker+'private Feishu prompt');const other=id('ev_17');
    expect(await preview(src)).toEqual({candidate:{taskId:other,channel:'feishu'}});
    expect(await preview(other)).toEqual({candidate:{taskId:src,channel:'slack'}});
    await proveImAssociationBrowser(r.app,token,src,other);
    expect((await r.app.request(base+'/'+src+'/im-association-preview',{headers})).headers.get('cache-control')).toBe('no-store');
    expect((await pause(0,['slack'])).status).toBe(200);
    expect(await preview(other)).toEqual({candidate:null});
    expect((await pause(1,[])).status).toBe(200);
    await postSlack(18,marker+'native thread reply',true,now+'.000010');
    expect(await preview(other)).toEqual({candidate:{taskId:src,channel:'slack'}});
    const ledger=new SqliteRuntimeLedger(db);
    expect(ledger.get(owner,other)).toMatchObject({text:marker+'private Feishu prompt',approval:{state:'pending'}});
    expect(ledger.get(owner,src)).toMatchObject({text:marker+'private Slack prompt',approval:{state:'pending'}});
    await postFeishu(19,marker+'indistinguishable second candidate');expect(await preview(src)).toEqual({candidate:null});
    expect(await r.pump()).toBe(0);expect(bind).not.toHaveBeenCalled();
    await r.close();r=launch();await postSlack(10,marker+'private Slack prompt');await postFeishu(17,marker+'private Feishu prompt');
    expect(await preview(src)).toEqual({candidate:null});
    await r.close();r=launch('another');
    expect((await r.app.request(base+'/'+src+'/im-association-preview',{headers})).status).toBe(404);
  }finally{await r.close();db.close();}
});
