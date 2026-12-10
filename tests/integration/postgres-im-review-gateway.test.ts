import {createCipheriv,createHash,createHmac} from 'node:crypto';
import {createRequire} from 'node:module';
import {expect,it,vi} from 'vitest';
import {pgImReviewMigration,postgresRuntimeMigration,type RuntimePostgres} from '../../packages/db/src/runtime/postgres.ts';
import {createPostgresRuntimeApp} from '../../apps/server/src/runtime/postgres-app.ts';
import {provisionPgImReview} from '../../apps/server/src/gateway/postgres-im-review.ts';
import {proveImAssociationBrowser} from '../helpers/web/im-association-browser.ts';

type Pg=RuntimePostgres&{exec(sql:string):Promise<unknown>;close():Promise<void>};
const {PGlite}=createRequire(new URL('../../packages/db/package.json',import.meta.url))('@electric-sql/pglite') as {PGlite:new()=>Pg};
const owner={tenant:'fixture',actor:'owner'},token='ae'.repeat(32),base='/v1/runtime/tasks';
const headers={authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'};
const slack={team:'TEAM',app:'APP',channel:'CHAN',user:'USER',bot:'UBOT',signingSecret:'syntheticSigningKeyOnly',associationWorkspace:'work'};
const feishu={installation:'fixture',app:'cli_fixture',tenant:'tn_fixture',user:'ou_owner',bot:'ou_bot',chat:'oc_local',associationWorkspace:'work',
  encryptKey:'synthetic-encryption-only',verificationToken:'synthetic-verify-only'};
const source={workspace:'work',configurationRevision:'d'.repeat(64)},setup={owner,driverId:'local-acp',slack,feishu,source};
const marker='[rundo-review WEB-17 fix 登录 cookie refresh]\n';
type App=ReturnType<typeof createPostgresRuntimeApp>;
function postSlack(r:App,n:number,options:{reply?:boolean;bad?:boolean;user?:string}={}){
  const now=String(Math.floor(Date.now()/1000));
  const body=JSON.stringify({type:'event_callback',team_id:slack.team,api_app_id:slack.app,event_id:'EV'+n,event:{
    type:'app_mention',user:options.user??slack.user,channel:slack.channel,ts:now+'.'+String(n).padStart(6,'0'),
    thread_ts:options.reply?'1924992000.444444':undefined,text:'<@UBOT> '+marker+'private Slack prompt'}});
  const sig='v0='+createHmac('sha256',slack.signingSecret).update('v0:'+now+':'+body).digest('hex');
  return r.app.request('/v1/runtime/channels/slack/events',{method:'POST',body,headers:{'x-slack-request-timestamp':now,
    'x-slack-signature':options.bad?'v0='+'0'.repeat(64):sig}});
}
function postFeishu(r:App,n:number,registered=feishu){
  const now=String(Math.floor(Date.now()/1000)),nonce='fixture',iv=Buffer.alloc(16,3);
  const event={schema:'2.0',header:{token:registered.verificationToken,app_id:registered.app,tenant_key:registered.tenant,event_id:'ev_'+n,event_type:'im.message.receive_v1'},
    event:{sender:{sender_type:'user',sender_id:{open_id:registered.user}},message:{message_id:'om_message_'+n,chat_id:registered.chat,chat_type:'group',
      mentions:[{key:'@_user_1',id:{open_id:registered.bot}}],message_type:'text',content:JSON.stringify({text:'@_user_1 '+marker+'private Feishu prompt'})}}};
  const cipher=createCipheriv('aes-256-cbc',createHash('sha256').update(registered.encryptKey).digest(),iv);
  const body=JSON.stringify({encrypt:Buffer.concat([iv,cipher.update(JSON.stringify(event)),cipher.final()]).toString('base64')});
  const sign=createHash('sha256').update(now+nonce+registered.encryptKey).update(body).digest('hex');
  return r.app.request('/v1/runtime/channels/feishu/events',{method:'POST',body,headers:{
    'x-lark-request-timestamp':now,'x-lark-request-nonce':nonce,'x-lark-signature':sign}});
}
const preview=async(r:App,id:string)=>(await r.app.request(base+'/'+id+'/im-association-preview',{headers})).json();
const features=async(r:App)=>(await r.app.request(base+'/features',{headers})).json();

it('two independently authenticated PostgreSQL compositions share signed root-only reviews without sharing prompts or approvals',async()=>{
  const db=new PGlite(),runs:App[]=[],bind=vi.fn(async()=>undefined);
  const launch=(generation?:number,reg=feishu)=>{
    const r=createPostgresRuntimeApp({store:db,owner,ownerToken:token,driverId:'local-acp',slack,feishu:reg,
      imAssociationGeneration:generation,hooks:{selectedEnrollment:source,bind,onText(){}}});runs.push(r);return r;
  };
  const provision=(action:string,generation:number,s=setup)=>provisionPgImReview(db,s,{action,generation});
  const id=async(message:string)=>(await db.query<{id:string}>('SELECT id FROM rundo_runtime_tasks WHERE message_id=$1',[message])).rows[0]?.id;
  try{
    await db.exec(postgresRuntimeMigration);
    const off=launch();expect((await features(off)).imAssociationPreview).toBeUndefined();
    expect((await off.app.request(base+'/00000000-0000-0000-0000-000000000000/im-association-preview',{headers})).status).toBe(404);
    expect((await db.query("SELECT to_regclass('rundo_runtime_im_review_scopes') AS scopes,to_regclass('rundo_runtime_im_review_candidates') AS candidates")).rows)
      .toEqual([{scopes:null,candidates:null}]);
    await db.exec(pgImReviewMigration);
    await expect(provision('attach',1)).rejects.toThrow();
    await expect(provisionPgImReview(db,{...setup,slack:undefined},{action:'activate',generation:1})).rejects.toThrow();
    const left=launch(await provision('activate',1)),right=launch(await provision('attach',1));
    expect((await features(left)).imAssociationPreview).toBe(true);
    expect((await postSlack(left,10,{bad:true})).status).toBe(401);
    await postSlack(left,11,{user:'STRANGER'});expect(await id('EV11')).toBeUndefined();
    expect((await postSlack(left,12)).status).toBe(200);expect((await postFeishu(right,13)).status).toBe(200);
    const from=(await id('EV12'))!,to=(await id('ev_13'))!;
    expect((await left.app.request(base+'/'+from+'/im-association-preview')).status).toBe(401);
    expect(await preview(left,from)).toEqual({candidate:{taskId:to,channel:'feishu'}});
    expect(await preview(right,to)).toEqual({candidate:{taskId:from,channel:'slack'}});
    await proveImAssociationBrowser(left.app,token,from,to);
    await postSlack(right,14,{reply:true});expect(await preview(right,to)).toEqual({candidate:{taskId:from,channel:'slack'}});
    const pause=(revision:number,pausedChannels:string[])=>right.app.request(base+'/operator-controls',{method:'PUT',headers,
      body:JSON.stringify({revision,pauseStarts:false,pausedChannels})});
    expect((await pause(0,['feishu'])).status).toBe(200);expect(await preview(left,from)).toEqual({candidate:null});
    await postFeishu(left,15);expect(await id('ev_15')).toBeUndefined();
    expect((await pause(1,[])).status).toBe(200);
    const resumed=launch(await provision('activate',1));expect(await preview(resumed,from)).toEqual({candidate:{taskId:to,channel:'feishu'}});
    const changed={...feishu,user:'ou_replacement'},next={...setup,feishu:changed};
    await expect(provision('activate',1,next)).rejects.toThrow();
    const rotated=launch(await provision('activate',2,next),changed);
    expect(await preview(left,from)).toEqual({candidate:null});expect(await preview(rotated,from)).toEqual({candidate:null});
    expect((await postSlack(left,20)).status).toBe(503);expect(await id('EV20')).toBeUndefined();
    // A replay under new registration cannot backfill historical roots.
    await postFeishu(rotated,13,changed);expect(await preview(rotated,to)).toEqual({candidate:null});
    await postSlack(rotated,21);await postFeishu(rotated,22,changed);
    expect(await preview(rotated,(await id('EV21'))!)).toEqual({candidate:{taskId:await id('ev_22'),channel:'feishu'}});
    await postSlack(rotated,23);expect(await preview(rotated,(await id('ev_22'))!)).toEqual({candidate:null});
    expect(await provision('deactivate',3,next)).toBeUndefined();await expect(provision('activate',2,next)).rejects.toThrow();
    expect(await preview(rotated,(await id('EV21'))!)).toEqual({candidate:null});
    const state=await db.query<{s:string;a:string}>('SELECT DISTINCT t.state s,a.state a FROM rundo_runtime_tasks t JOIN rundo_runtime_approvals a ON a.task_id=t.id');
    expect(state.rows).toEqual([{s:'queued',a:'pending'}]);expect(bind).not.toHaveBeenCalled();
  }finally{for(const r of runs)await r.close();await db.close();}
},40_000);
