import {createHmac,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';
import {initialPromptWithRules} from '../../packages/core/src/session/initial-rules.ts';
import {initLocalToken} from '../../packages/protocol/src/local/token.ts';

const origin='http://127.0.0.1:19123',reviews='/v1/runtime/private-slack-rules',tasks='/v1/runtime/tasks';
const slack={team:'TEAM01',app:'APP01',user:'USER01',bot:'BOT01',channel:'CHAN01',signingSecret:'SyntheticSlackSigningSecret01',
  directApproval:true,statusCardUrl:'https://rundo.example.test/',statusToken:'xoxb-fixtureOnlyToken0001'};
const owner={tenant:'fixture',actor:'owner'},workspace='project',instruction='Review the example.\nOnly report findings.';
const raw='<@BOT01>  /review-rules   '+instruction+'  ',rule='Owner-private style guidance.';
const peer=fileURLToPath(new URL('../helpers/acp-v2-rule-enrollment-peer.mjs',import.meta.url));

it.skipIf(!['linux','darwin'].includes(process.platform))('commits exactly one signed Slack rule review, and sends one ACP prompt only after private approval on the original enrollment',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-slack-rule-')));
  const home=join(root,'home'),project=join(root,'project'),rebound=join(root,'rebound'),wire=join(root,'wire');
  const db=new DatabaseSync(join(root,'state.sqlite'));
  const outbound=vi.fn(async()=>{throw Error('private Slack rules must not cause any outbound request');});
  vi.stubGlobal('fetch',outbound);
  let cleanup:(()=>Promise<void>)|undefined;
  try{
    await initLocalToken(home);await mkdir(project);await mkdir(rebound);
    const timestamp=String(Math.floor(Date.now()/1000)),stamp=timestamp+'.000001',cardTs=timestamp+'.000009';
    const bin=await realpath(process.execPath);
    async function boot(cwd:string,enable=true){
      const registration=await enrollLocalRuntime({directory:home,tenant:owner.tenant,owner:owner.actor,port:0,memories:true,slack,
        agent:{root:cwd,workspace,executable:bin,args:[peer,wire,join(root,'hold')]}});
      const app=createRuntimeApp({db,owner,ownerToken:registration.ownerToken,driverId:'local-acp',slack,enableTunnel:true,
        memoryWorkspace:workspace,...(enable?{privateSlackRuleWorkspace:workspace}:{}),localExecutionAvailable:registration.localExecutionAvailable,
        hooks:{bind:registration.bind,selectedEnrollment:registration.selectedEnrollment,onText(){},reconcileResult:registration.reconcileResult}});
      app.bindLoopback(origin);
      cleanup=async()=>{await app.close();registration.close();};
      const api=(path:string,body?:object,auth=registration.ownerToken,requestOrigin=origin)=>
        app.app.request(origin+path,{method:body?'POST':'GET',headers:{authorization:'Bearer rundo-owner-'+auth,
          'content-type':'application/json',origin:requestOrigin},body:body?JSON.stringify(body):undefined});
      const signed=(path:string,body:string,contentType='application/json',badSignature=false)=>{
        const signature=badSignature?'0'.repeat(64):createHmac('sha256',slack.signingSecret).update('v0:'+timestamp+':'+body).digest('hex');
        return app.app.request(origin+'/v1/runtime/channels/slack/'+path,{method:'POST',body,headers:{'content-type':contentType,
          'x-slack-request-timestamp':timestamp,'x-slack-signature':'v0='+signature}});
      };
      const event=(text=raw,eventId='EVENT01',ts=stamp)=>signed('events',JSON.stringify({
        type:'event_callback',team_id:slack.team,api_app_id:slack.app,event_id:eventId,
        event:{type:'app_mention',user:slack.user,channel:slack.channel,ts,text}}));
      return {app,registration,api,signed,event};
    }
    let host=await boot(project,false);
    expect(await(await host.event()).text()).toBe('ok'); // unconfigured: reserved; no shadow task
    expect(db.prepare('SELECT COUNT(*) AS n FROM runtime_tasks').get()?.n).toBe(0);
    expect((await host.api(reviews)).status).toBe(404);
    await cleanup!();cleanup=undefined;host=await boot(project);
    const approvedRevision=host.registration.selectedEnrollment.configurationRevision;
    expect((await host.api(tasks+'/memories/global',{body:rule})).status).toBe(201);
    expect(await(await host.event()).text()).toBe('ok');
    const list=async()=>{
      const response=await host.api(reviews);expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      return (await response.json()).items as {id:string;approvalState:string;state:string}[];
    };
    expect(await list()).toHaveLength(1);
    const id=(await list())[0]!.id;
    expect(await list()).toEqual([{id,state:'queued',approvalState:'pending'}]);
    const read=async()=>{
      const response=await host.api(reviews+'/'+id);expect(response.status).toBe(200);
      return (await response.json()).review;
    };
    const initial=await read(),prompt=initialPromptWithRules(instruction,[{body:rule}],[]);
    expect(initial).toMatchObject({id,rawText:raw,prompt,workspace,approvalState:'pending',canApprove:true});
    const grant={approvalId:initial.approvalId,actionDigest:initial.actionDigest};
    const approve={...grant,decision:'approve'};
    const decide=()=>host.api(reviews+'/'+id+'/decision',approve);
    const rows=()=>db.prepare('SELECT COUNT(*) AS n FROM runtime_tasks').get()?.n;
    const state=()=>db.prepare('SELECT state FROM runtime_approvals WHERE task_id=?').get(id)?.state;
    const prompts=async()=>(await readFile(wire,'utf8').catch(()=>'')).split('\n').filter(Boolean)
      .map(line=>JSON.parse(line)).filter(frame=>frame.method==='session/prompt');

    expect((await host.api(reviews+'/'+id,undefined,'00'.repeat(32))).status).toBe(401);
    expect((await host.api(reviews+'/'+id+'/decision',approve,undefined,'https://untrusted.example.test')).status).toBe(403);
    expect((await host.api(reviews+'/'+id+'/decision',{...approve,actionDigest:'00'.repeat(32)})).status).toBe(409);
    expect((await host.api(tasks+'/'+id)).status).toBe(404);
    expect((await host.api(tasks+'/'+id+'/approval',approve)).status).toBe(404);
    expect((await host.api(tasks+'/'+id+'/approval?view=launch-receipt',approve)).status).toBe(404);
    expect(await(await host.api(tasks+'/device-preflight',{bindings:[{taskId:id,...grant}]})).json()).toEqual({readyTaskIds:[]});
    const leases='/v1/runtime/devices/leases',created=await host.api(leases,{nodeId:'synthetic-node'});
    expect(created.status).toBe(201);
    const {nodeId,leaseId}=await created.json();
    expect((await host.api(leases+'/commands',{nodeId,leaseId,requestId:randomUUID(),taskId:id,kind:'TASK_DISPATCH'})).status).toBe(404);
    expect((await host.api(tasks+'/'+id+'/send-approval-notice',grant)).status).toBe(404);
    // Model a matching old native card; even valid Slack HMAC and persisted card proof cannot provide this lane's owner decision.
    const installation='slack-live-'+slack.team+'-'+slack.app,thread=slack.channel+':'+stamp;
    const tag=createHmac('sha256',slack.signingSecret).update(JSON.stringify(['rundo-slack-approval-v1',
      slack.team,slack.app,slack.user,slack.bot,slack.channel,owner.tenant,owner.actor,installation,thread,id,
      grant.approvalId,grant.actionDigest,initial.expiresAt,'approve'])).digest('hex');
    db.prepare("INSERT INTO runtime_approval_delivery VALUES(?,'sent')").run(id);
    db.prepare('INSERT INTO runtime_approval_card VALUES(?,?)').run(id,cardTs);
    const payload=JSON.stringify({type:'block_actions',api_app_id:slack.app,user:{id:slack.user},team:{id:slack.team},
      channel:{id:slack.channel},container:{type:'message',channel_id:slack.channel,message_ts:cardTs},
      message:{user:slack.bot,ts:cardTs,thread_ts:stamp},actions:[{
        type:'button',block_id:'rundo_start_review_v1',action_id:'rundo_approve_start',value:id+'.'+tag}]});
    const response=await host.signed('actions',new URLSearchParams({payload}).toString(),'application/x-www-form-urlencoded');
    expect(response.status).toBe(409);
    db.prepare('DELETE FROM runtime_approval_delivery WHERE task_id=?').run(id);
    db.prepare('DELETE FROM runtime_approval_card WHERE task_id=?').run(id);
    expect(state()).toBe('pending');
    await host.app.pump();
    expect(await prompts()).toEqual([]);

    // Chronologically later rules and same-source delivery retries do not change the review or add a task.
    expect((await host.api(tasks+'/memories',{body:'New preference after submission.'})).status).toBe(201);
    expect(await(await host.event()).text()).toBe('ok');
    const changedSource=await host.event(raw+' changed');
    expect(changedSource.status).toBe(503);expect(await changedSource.text()).not.toContain(raw);
    expect(rows()).toBe(1);expect(await read()).toEqual(initial);

    await cleanup!();cleanup=undefined;host=await boot(rebound);
    expect(host.registration.selectedEnrollment.workspace).toBe(workspace);
    expect(host.registration.selectedEnrollment.configurationRevision).not.toBe(approvedRevision);
    const unbound=await host.api(reviews+'/'+id);
    expect(unbound.status).toBe(409);expect(await unbound.text()).not.toContain(rule);
    expect((await decide()).status).toBe(409);
    expect(state()).toBe('pending');
    await host.app.pump();expect(await prompts()).toEqual([]);

    await cleanup!();cleanup=undefined;host=await boot(project);
    expect((await decide()).status).toBe(200);
    expect((await decide()).status).toBe(200); // exact owner retry acknowledges without a second start
    await cleanup!();cleanup=undefined;host=await boot(rebound);
    await host.app.pump();expect(await prompts()).toEqual([]);
    expect(state()).toBe('approved'); // previous approval cannot authorize a different physical checkout
    await cleanup!();cleanup=undefined;host=await boot(project);
    await vi.waitFor(async()=>{await host.app.pump();expect((await read()).state).toBe('succeeded');},{timeout:6000});
    expect(state()).toBe('approved');
    expect(await prompts()).toEqual([{method:'session/prompt',text:prompt,model:'brisk',effort:'low'}]);
    expect(await(await host.event()).text()).toBe('ok');
    expect(rows()).toBe(1);
    expect((await host.api(tasks+'/'+id+'/send-status',{state:'succeeded'})).status).toBe(404);
    expect(outbound).not.toHaveBeenCalled();

    // Plain signed Slack continues to create a regular, separate approval without rules injection.
    expect(await(await host.event('<@BOT01> normal request','EVENT02',timestamp+'.000002')).text()).toBe('ok');
    expect(rows()).toBe(2);
    const regular=(await(await host.api(tasks)).json()).items as {id:string}[];
    expect(regular).toHaveLength(1);expect(regular[0]?.id).not.toBe(id);
    const {task}=await(await host.api(tasks+'/'+regular[0]?.id)).json();
    expect(task.externalRequest).toEqual({source:'slack',text:'normal request'});
    expect(task.approval.state).toBe('pending');
    await host.app.pump();expect(await prompts()).toHaveLength(1);
  }finally{
    try{await cleanup?.();}finally{db.close();vi.unstubAllGlobals();await rm(root,{recursive:true,force:true});}
  }
},20_000);
