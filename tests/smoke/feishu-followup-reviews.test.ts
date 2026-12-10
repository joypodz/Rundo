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

import {readFileSync,writeFileSync,mkdirSync,realpathSync,renameSync} from 'node:fs';
import {createRequire} from 'node:module';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';
import {SqliteRuntimeFollowups} from '../../packages/db/src/runtime/followups.ts';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';
import {initLocalToken} from '../../packages/protocol/src/local/token.ts';

const browserTool=process.env.RUNDO_BROWSER_TOOL,executable=process.env.RUNDO_BROWSER_EXECUTABLE;
it.skipIf(!['linux','darwin'].includes(process.platform)).each(['queue','steer','expired','changed','uncertain','refusal','operator',
    ...(browserTool&&executable?['browser' as const]:[])] as const)(
  'independently authorizes native signed Feishu review on the attached original ACP run: %s',async scenario=>{
  const root='om_signed_root',parent='om_sent_child',group={root,parent,group:true,mention:true};
  const config={...feishu,liveStatusCard:true,intakeReceipt:true,nativeThreadFollowup:true,reviewedTurnWorkspace:'work',
    statusCardUrl:'https://rundo.example.test/',statusToken:'preissued_fixture_only'};
  const msw=setupServer(http.post('http://127.0.0.1:19319/open-apis/im/v1/messages/'+root+'/reply',()=>
    HttpResponse.json({code:0,data:{root_id:root,message_id:parent,chat_id:feishu.chat}})),
    http.patch('http://127.0.0.1:19319/open-apis/im/v1/messages/'+parent,()=>HttpResponse.json({code:0,data:{}})));
  msw.listen({onUnhandledFrame:'error'});
  const restore=mapFixtureOrigins(new Map([['https://open.feishu.cn','http://127.0.0.1:19319']]));
  const dir=realpathSync(mkdtempSync(join(tmpdir(),'rundo-reviewed-turn-'))),home=join(dir,'state'),work=join(dir,'work');
  mkdirSync(work);await initLocalToken(home);
  const init=await enrollLocalRuntime({tenant:owner.tenant,owner:owner.actor,directory:home,port:0,feishu:config,
    agent:{root:work,workspace:'work',executable:realpathSync(process.execPath),args:[fileURLToPath(new URL('../helpers/acp-feishu-reviewed-turn-peer.mjs',import.meta.url)),dir],handoffExitProof:true}},'sqlite');
  let at=Date.now();
  const db=new DatabaseSync(':memory:'),r=createRuntimeApp({db,driverId:'local-acp',owner,ownerToken,clock:()=>at,
    localExecutionAvailable:init.localExecutionAvailable,feishu:config,handoffSource:init.handoffSource,
    hooks:{bind:init.bind,selectedEnrollment:init.selectedEnrollment,reconcileResult:init.reconcileResult,onText(){}}});
  const listener=scenario==='browser'?await listenRuntimeLoopback(r):undefined;
  const origin=listener?.url??'http://127.0.0.1:18412';if(!listener)r.bindLoopback(origin);
  const post=(route:string,body:object,extra?:Record<string,string>)=>r.app.request(origin+route,{method:'POST',headers:{...headers,origin,...extra},body:JSON.stringify(body)});
  const ledger=new SqliteRuntimeLedger(db);
  const touch=(name:string)=>writeFileSync(join(dir,name),'1');
  const written=()=>readFileSync(join(dir,'wire.jsonl'),'utf8').trim().split('\n').map(x=>JSON.parse(x));
  const waiting={timeout:4000,interval:20},text='exact signed correction';
  try{
    await send(r,1,'initial work',{group:true,mention:true,messageId:root});
    const [{id}]=await tasks(r),gate=ledger.get(owner,id)!.approval!;
    await r.pump();await vi.waitFor(()=>expect(db.prepare('SELECT child FROM runtime_feishu_live_cards WHERE id=?').get(id)?.child).toBe(parent),waiting);
    await send(r,2,'/follow --here before start',group);
    const [before]=await inbox(r);
    const pathFor=(review:string)=>base+'/'+id+'/feishu-followup-reviews/'+review+'/turn';
    expect((await post(pathFor(before!.id)+'/preview',{mode:'queue'})).status).toBe(409);
    if(scenario==='steer'||scenario==='expired'||scenario==='operator')touch('tool');
    if(scenario==='uncertain')touch('lose');
    ledger.decideApproval(owner,id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    await r.pump();await vi.waitFor(()=>expect(ledger.get(owner,id)?.state).toBe('running'),waiting);
    await send(r,2,'/follow --here amended',{...group,messageId:'om_replay'});
    await send(r,3,'/follow '+id+' explicitly named',{...group});
    await send(r,4,'/follow --here '+text,group);
    const items=(await (await r.app.request(origin+path,{headers})).json()).items as {id:string;taskId:string;text:string}[],live=items.find(x=>x.text===text)!;
    expect(live).toMatchObject({canForward:true});
    for(const x of items.filter(x=>x.id!==live.id))expect((await post(pathFor(x.id)+'/preview',{mode:'queue'})).status).toBe(409);
    const url=pathFor(live.id),mode=scenario==='steer'||scenario==='expired'||scenario==='operator'?'steer':'queue';
    const otherHeaders:Record<string,string>[]=[{origin:'https://elsewhere.invalid'},{authorization:'Bearer lease-secret'}];
    for(const ext of otherHeaders)expect((await post(url+'/preview',{mode},ext)).ok).toBe(false);
    expect((await post(url+'/preview',{mode,text:'changed'})).status).toBe(400);
    const t=await(await post(url+'/preview',{mode})).json();
    expect(t).toMatchObject({text,id:live.id,taskId:id,mode,runId:ledger.get(owner,id)?.externalId});
    expect(written()).toHaveLength(1);expect(db.prepare('SELECT count(*) AS n FROM runtime_followups').get()?.n).toBe(0);
    const cmd={action:'send-reviewed-feishu-turn-once',digest:t.digest};
    expect((await post(url+'/confirm',{...cmd,digest:'e'.repeat(64)})).status).toBe(409);
    if(scenario==='browser'){
      const {chromium}=createRequire(join(browserTool!,'proof.cjs'))('playwright-core');
      const browser=await chromium.launch({executablePath:executable,headless:true,chromiumSandbox:true,args:['--no-proxy-server','--disable-background-networking']});
      try{
        const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
        const writes:string[]=[];page.setDefaultTimeout(4500);
        await context.route('**/*',async(w:{request():{url():string;method():string};abort():Promise<void>;continue():Promise<void>})=>{
          const u=new URL(w.request().url());if(u.origin!==origin)return w.abort();
          if(w.request().method()==='POST')writes.push(u.pathname);return w.continue();
        });
        await page.goto(origin);await page.locator('#token').fill(ownerToken);await page.locator('#connect button').click();
        const row=page.locator('#feishu-review-list li').filter({hasText:text});await row.locator('summary').click();
        await row.getByRole('button',{name:'预览：下轮补充'}).click();await row.locator('pre').waitFor();
        expect(await row.locator('pre').textContent()).toBe(text);expect(writes).toEqual([url+'/preview']);
        await row.getByRole('button',{name:'确认发送这条原文一次'}).click();
        await vi.waitFor(()=>expect(writes).toEqual([url+'/preview',url+'/confirm']));
        await vi.waitFor(()=>expect(db.prepare('SELECT digest FROM runtime_feishu_turn_pins WHERE id=?').get(live.id)?.digest).toBe(t.digest));
      }finally{await browser.close();}
    }else{
      expect((await post(url+'/confirm',cmd)).status).toBe(200);
      expect((await post(url+'/confirm',cmd)).status).toBe(200);
    }
    // An old/default SqliteRuntimeFollowups only claims ordinary 'approved' rows, never this grant.
    const plain=new SqliteRuntimeFollowups(db,ledger,()=>at);
    expect(plain.claim(owner,id,t.runId)).toBeUndefined();
    expect(db.prepare("SELECT count(*) AS n FROM runtime_followups WHERE state='approved'").get()?.n).toBe(0);
    await vi.waitFor(()=>expect(db.prepare('SELECT state FROM runtime_followups WHERE id=?').get(live.id)?.state).toBe('claimed'),waiting);
    expect(written()).toHaveLength(1);
    if(scenario==='operator'){await post(base+'/'+id+'/cancel',{});await r.pump();}
    else if(scenario==='expired'){at+=31_000;touch('finished-tool');await delay(180);touch('end');}
    else if(scenario==='changed'){renameSync(work,work+'-old');mkdirSync(work);touch('end');}
    else if(scenario==='steer'){await delay(160);expect(written()).toHaveLength(1);touch('finished-tool');}
    else touch(scenario==='refusal'?'error':'end');
    if(scenario==='expired'||scenario==='changed'||scenario==='refusal'||scenario==='operator'){
      await vi.waitFor(()=>expect(['expired','uncertain']).toContain(db.prepare('SELECT state FROM runtime_followups WHERE id=?').get(live.id)?.state),waiting);
      expect(written().filter(x=>x.prompt)).toHaveLength(1);
      expect(written().filter(x=>x.cancel)).toHaveLength(scenario==='operator'?1:0);
      if(scenario==='operator'||scenario==='expired')await vi.waitFor(async()=>{await r.pump();expect(ledger.get(owner,id)?.state).toBe(scenario==='operator'?'cancelled':'succeeded');},waiting);
      if(scenario==='refusal')await vi.waitFor(async()=>{await r.pump();expect(ledger.get(owner,id)?.state).toBe('failed');},waiting);
    }else{
      await vi.waitFor(()=>expect(db.prepare('SELECT state FROM runtime_followups WHERE id=?').get(live.id)?.state)
        .toBe(scenario==='uncertain'?'uncertain':'inserted'),waiting);
      expect(written().filter(x=>x.cancel)).toHaveLength(scenario==='steer'?1:0);
      expect(written().filter(x=>x.idempotencyKey===live.id)).toEqual([{idempotencyKey:live.id,prompt:[{type:'text',text}]}]);
    }
    await r.pump();await send(r,5,'/follow --here different',{...group,messageId:'om_4'});
    expect(db.prepare('SELECT COUNT(*) AS n FROM runtime_feishu_turn_pins').get()?.n).toBe(1);
    expect((await inbox(r)).find(x=>x.id===live.id)?.text).toBe(text); // result/receipt never silently dismisses human input
  }finally{if(listener)await listener.close();else await r.close();init.close();db.close();restore();msw.close();rmSync(dir,{recursive:true,force:true});}
});
