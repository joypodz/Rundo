import {createCipheriv,createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {mapFixtureOrigins} from '../helpers/msw-loopback.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';

const feishu={installation:'fixture-install',app:'cli_fixture',tenant:'tenant_fixture',user:'ou_owner',bot:'ou_bot',
  chat:'oc_room',encryptKey:'synthetic-encryption-for-tests',verificationToken:'synthetic-verification-for-tests',threadFollowup:true};
const owner={tenant:'fixture',actor:'owner'},ownerToken='a9'.repeat(32);
const headers={authorization:'Bearer rundo-owner-'+ownerToken,'content-type':'application/json'};
const base='/v1/runtime/tasks',path=base+'/feishu-followup-reviews';
const hooks=()=>({bind:vi.fn(async()=>undefined),onText(){}});
type Runtime=ReturnType<typeof createRuntimeApp>;
type Registration=NonNullable<Parameters<typeof createRuntimeApp>[0]['feishu']>;
const launch=(db:DatabaseSync,config:Registration=feishu,driverId='local-acp')=>createRuntimeApp({owner,ownerToken,driverId,db,feishu:config,hooks:hooks()});
async function send(r:Runtime,n:number,text:string,opt:{root?:string;parent?:string;messageId?:string;user?:string;chat?:string;group?:boolean;
    mention?:boolean;sign?:boolean;cfg?:typeof feishu}={}){
  const cfg=opt.cfg??feishu,mention=opt.mention===true;
  const event={schema:'2.0',header:{event_type:'im.message.receive_v1',app_id:cfg.app,tenant_key:cfg.tenant,
    token:cfg.verificationToken,event_id:'ev_'+n},event:{
      sender:{sender_type:'user',sender_id:{open_id:opt.user??cfg.user}},
      message:{message_id:opt.messageId??'om_'+n,chat_id:opt.chat??cfg.chat,chat_type:opt.group?'group':'p2p',
        root_id:opt.root,parent_id:opt.parent??opt.root,message_type:'text',content:JSON.stringify({text:mention?'@_user_1 '+text:text}),
        ...(mention?{mentions:[{key:'@_user_1',id:{open_id:cfg.bot}}]}:{})}}};
  const iv=Buffer.alloc(16,8),cipher=createCipheriv('aes-256-cbc',createHash('sha256').update(cfg.encryptKey).digest(),iv);
  const body=JSON.stringify({encrypt:Buffer.concat([iv,cipher.update(JSON.stringify(event)),cipher.final()]).toString('base64')});
  const time=String(Math.trunc(Date.now()/1000)),nonce='fixture_nonce';
  const signature=createHash('sha256').update(time+nonce+cfg.encryptKey).update(body).digest('hex');
  return r.app.request('/v1/runtime/channels/feishu/events',{method:'POST',body,headers:{
    'x-lark-request-timestamp':time,'x-lark-request-nonce':nonce,'x-lark-signature':opt.sign===false?'0'.repeat(64):signature}});
}
const inbox=async(r:Runtime)=>((await (await r.app.request(path,{headers})).json()) as
  {items:Array<{id:string;taskId:string;text:string}>}).items;
const tasks=async(r:Runtime)=>((await (await r.app.request(base,{headers})).json()) as {items:Array<{id:string}>}).items;
const dismiss=(r:Runtime,task:string,id:string,origin?:string)=>r.app.request(base+'/'+task+'/feishu-followup-reviews/'+id+'/dismiss',{
  method:'POST',headers:{...headers,...(origin?{origin}:{})},body:'{}'});

it('keeps signed exact-thread supplements private across final settlement and restart; retries cannot recreate dismissed reviews',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'rundo-review-')),file=join(dir,'ledger.sqlite');
  let db=new DatabaseSync(file),r=launch(db);
  try{
    expect((await r.app.request(path)).status).toBe(401);
    expect(await (await r.app.request(base+'/features',{headers})).json()).toMatchObject({feishuFollowupReviews:true});
    expect((await send(r,1,'initial work',{group:true,mention:true})).status).toBe(200);
    const [{id}]=await tasks(r),prefix='/follow '+id+' ',root='om_1',ledger=new SqliteRuntimeLedger(db);
    const review=ledger.get(owner,id)!.approval!;
    const text='private supplement',cmd=prefix+text;
    expect((await send(r,2,cmd,{root,sign:false})).status).toBe(401);
    for(const [n,body,opt] of [
      [4,cmd,{root,user:'ou_else'}],[5,cmd,{root,group:true}],[6,cmd,{root,chat:'oc_other'}],
      [7,cmd,{root:'om_other'}],[8,cmd,{}],[9,cmd,{root,messageId:root}],
      [10,'/follow malformed',{root}],[11,prefix+'界'.repeat(1001),{root}],
    ] as const)expect(await (await send(r,n,body,opt)).json()).toEqual({ok:true});
    const pause=(pausedChannels:string[],revision:number)=>r.app.request(base+'/operator-controls',{
      method:'PUT',headers,body:JSON.stringify({pauseStarts:false,pausedChannels,revision})});
    expect((await pause(['feishu'],0)).status).toBe(200);
    expect(await (await send(r,12,cmd,{root})).json()).toEqual({ok:true});
    expect((await pause([],1)).status).toBe(200);
    expect(await inbox(r)).toEqual([]);
    for(const [n,opt,body] of [[13,{root,group:true,mention:true},cmd],[13,{root,messageId:'om_changed'},prefix+'different'],
      [14,{root,messageId:'om_13'},prefix+'different']] as const)
      expect(await (await send(r,n,body,opt)).json()).toEqual({ok:true});
    expect(await inbox(r)).toEqual([{id:expect.any(String),taskId:id,text}]);
    expect(await tasks(r)).toHaveLength(1);
    expect(ledger.get(owner,id)?.approval).toEqual(review);
    expect(await r.pump()).toBe(0);
    ledger.decideApproval(owner,id,{approvalId:review.id,actionDigest:review.actionDigest,decision:'approve'});
    expect(ledger.begin(owner,id)).toBe(true);
    ledger.attach(owner,id,'fixture-run');
    expect(ledger.recordFinal(owner,id,'fixture-run',{state:'succeeded',summary:'verified original outcome'})).toBe(true);
    // The Worker has durably reported success, but the ledger has not yet settled the task.
    expect(ledger.get(owner,id)?.state).toBe('running');
    expect(await (await send(r,17,prefix+'during settlement',{root})).json()).toEqual({ok:true});
    expect(ledger.applyFinal(owner,id)).toBe(true);
    expect(await (await send(r,15,prefix+'new after result',{root})).json()).toEqual({ok:true});
    const saved=await inbox(r);
    expect(saved.map(x=>x.text)).toEqual(['new after result','during settlement',text]);
    expect((await r.app.request(path,{headers})).headers.get('cache-control')).toBe('no-store');
    expect(await (await r.app.request(base+'/'+id,{headers})).text()).not.toContain(text);
    expect(await (await r.app.request(base+'/'+id+'/timeline',{headers})).text()).not.toContain(text);
    expect(ledger.get(owner,id)).toMatchObject({state:'succeeded',summary:'verified original outcome',text:'initial work',approval:{state:'approved',id:review.id}});
    await r.close();db.close();db=new DatabaseSync(file);r=launch(db);
    expect(await inbox(r)).toEqual(saved);
    expect((await dismiss(r,id,saved[2]!.id,'https://elsewhere.invalid')).status).toBe(403);
    expect((await dismiss(r,randomUUID(),saved[2]!.id)).status).toBe(404);
    for(let i=0;i<2;i++)expect(await (await dismiss(r,id,saved[2]!.id)).json()).toEqual({dismissed:true});
    expect(await (await send(r,16,cmd,{root,messageId:'om_13'})).json()).toEqual({ok:true});
    expect((await inbox(r)).map(x=>x.text)).toEqual(['new after result','during settlement']);
    for(const cfg of [{...feishu,user:'ou_replaced'},{...feishu,chat:'oc_new'},{...feishu,app:'cli_new'}]){
      await r.close();r=launch(db,cfg);
      expect(await inbox(r)).toEqual([]);
      expect((await dismiss(r,id,saved[0]!.id)).status).toBe(404);
      expect(await (await send(r,18,cmd,{root,cfg})).json()).toEqual({ok:true});
    }
    await r.close();r=launch(db,feishu,'different-driver');
    expect(await inbox(r)).toEqual([]);
    await r.close();r=launch(db);
    expect((await inbox(r)).map(x=>x.text)).toEqual(['new after result','during settlement']);
  }finally{await r.close();db.close();rmSync(dir,{recursive:true,force:true});}
});
it('reserves the disabled command and never backfills authority for tasks accepted before enabling follow-up',async()=>{
  const db=new DatabaseSync(':memory:');let r=launch(db,{...feishu,threadFollowup:false});
  try{
    expect((await send(r,1,'old work')).status).toBe(200);
    const [{id}]=await tasks(r),cmd='/follow '+id+' correction';
    expect((await send(r,2,cmd,{root:'om_1'})).status).toBe(200);
    expect((await r.app.request(path,{headers})).status).toBe(404);
    expect(await tasks(r)).toHaveLength(1);
    await r.close();r=launch(db);
    await send(r,1,'old work'); // redelivery does not retroactively acquire a trusted binding
    expect(await (await send(r,3,cmd,{root:'om_1'})).json()).toEqual({ok:true});
    expect(await inbox(r)).toEqual([]);
  }finally{await r.close();db.close();}
});
it('bounds the pending inbox, retries on saturation and frees capacity only after an owner dismissal',async()=>{
  const db=new DatabaseSync(':memory:'),r=launch(db);
  try{
    await send(r,1,'work');const [{id}]=await tasks(r),cmd='/follow '+id+' correction',root='om_1';
    for(let i=2;i<=65;i++)expect((await send(r,i,cmd,{root})).status).toBe(200);
    expect((await send(r,66,cmd,{root})).status).toBe(503);
    expect((await send(r,65,cmd,{root})).status).toBe(200); // even when full, an existing receipt is acknowledged
    const open=await inbox(r);
    expect(open).toHaveLength(50);
    expect((await dismiss(r,id,open[0]!.id)).status).toBe(200);
    expect((await send(r,66,cmd+' after retry',{root})).status).toBe(200);
    expect((await inbox(r))[0]?.text).toBe('correction after retry');
  }finally{await r.close();db.close();}
});

it('binds an opt-in UUID-free marked reply to one confirmed provider card, never chooses among same-thread tasks',async()=>{
  const root='om_root_fixture',parent='om_confirmed_card',cmd='/follow --here ',group={root,parent,group:true,mention:true};
  const config={...feishu,liveStatusCard:true,intakeReceipt:true,nativeThreadFollowup:true,
    statusCardUrl:'https://rundo.example.test/',statusToken:'preissued_fixture_only'};
  const intercepted=setupServer(http.post('http://127.0.0.1:19319/open-apis/im/v1/messages/'+root+'/reply',()=>
    HttpResponse.json({code:0,data:{root_id:root,message_id:parent,chat_id:feishu.chat}})));
  intercepted.listen({onUnhandledFrame:'error'});
  const restore=mapFixtureOrigins(new Map([['https://open.feishu.cn','http://127.0.0.1:19319']]));
  const dir=mkdtempSync(join(tmpdir(),'rundo-native-review-')),file=join(dir,'ledger.sqlite');
  let db=new DatabaseSync(file),r=launch(db,config);
  try{
    expect(await (await send(r,1,'initial task',{group:true,mention:true,messageId:root})).json()).toEqual({ok:true});
    const [{id}]=await tasks(r),ledger=new SqliteRuntimeLedger(db),approval=ledger.get(owner,id)!.approval!;
    // No admitted review until the provider replies with a confirmed child in the exact original room/thread.
    expect(await (await send(r,2,cmd+'before confirmed card',group)).json()).toEqual({ok:true});
    expect(await inbox(r)).toEqual([]);
    await r.pump();
    await vi.waitFor(()=>expect(db.prepare('SELECT child FROM runtime_feishu_live_cards WHERE id=?').get(id)).toMatchObject({child:parent}));
    for(const [n,opt] of [[3,{...group,parent:'om_unbound_card'}],[4,{...group,root:'om_another_thread'}],
      [5,{...group,parent:root}],[6,{...group,user:'ou_else'}],[7,{...group,mention:false}],
      [8,{...group,chat:'oc_else'}],[9,{}]] as const)
      expect(await (await send(r,n,cmd+'not admitted',opt)).json()).toEqual({ok:true});
    expect((await send(r,10,cmd+'unsigned',{...group,sign:false})).status).toBe(401);
    await send(r,11,'casual group chat',{group:true,root,parent});
    expect(await tasks(r)).toHaveLength(1);expect(await inbox(r)).toEqual([]);
    expect(await (await send(r,12,cmd+'saved before settlement',group)).json()).toEqual({ok:true});
    await send(r,12,cmd+'event-id replay',{...group,messageId:'om_changed'});
    await send(r,13,cmd+'message-id replay',{...group,messageId:'om_12'});
    expect(await inbox(r)).toEqual([{id:expect.any(String),taskId:id,text:'saved before settlement'}]);
    expect(ledger.get(owner,id)?.approval).toEqual(approval);
    ledger.decideApproval(owner,id,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});
    expect(ledger.begin(owner,id)).toBe(true);ledger.attach(owner,id,'fixture-run');
    expect(ledger.recordFinal(owner,id,'fixture-run',{state:'succeeded',summary:'original only'})).toBe(true);
    expect(ledger.applyFinal(owner,id)).toBe(true);
    await r.close();db.close();db=new DatabaseSync(file);
    r=launch(db,{...config,nativeThreadFollowup:false});
    expect(await (await send(r,14,cmd+'disabled',group)).json()).toEqual({ok:true});
    expect(await inbox(r)).toHaveLength(1);
    await r.close();r=launch(db,config);
    expect(await (await send(r,15,cmd+'after restart and terminal',group)).json()).toEqual({ok:true});
    const saved=await inbox(r);
    expect(saved.map(x=>x.text)).toEqual(['after restart and terminal','saved before settlement']);
    await send(r,16,'second distinct task in original group thread',{root,group:true,mention:true});
    expect(await tasks(r)).toHaveLength(2);
    expect(await (await send(r,17,cmd+'ambiguous',group)).json()).toEqual({ok:true});
    expect(await inbox(r)).toEqual(saved);expect(await tasks(r)).toHaveLength(2);
    expect(new SqliteRuntimeLedger(db).get(owner,id)).toMatchObject({state:'succeeded',summary:'original only',approval:{id:approval.id,state:'approved'}});
  }finally{await r.close();db.close();rmSync(dir,{recursive:true,force:true});restore();intercepted.close();}
});
