import {createHmac,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {parseRelayConfig,scopedDeviceAction} from '../../apps/cli/src/daemon/device-relay-command.ts';
import {daemonRuntimeLaunch,daemonRuntimePreflight,daemonRuntimeStatus} from '../../apps/cli/src/daemon/runtime-bridge.ts';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';
import {createPostgresRuntimeApp} from '../../apps/server/src/runtime/postgres-app.ts';
import {postgresRuntimeMigration,type RuntimePostgres} from '../../packages/db/src/runtime/postgres.ts';
import {initLocalToken} from '../../packages/protocol/src/local/token.ts';

type Pg=RuntimePostgres&{exec(sql:string):Promise<unknown>;close():Promise<void>};
const {PGlite}=createRequire(new URL('../../packages/db/package.json',import.meta.url))('@electric-sql/pglite') as {PGlite:new()=>Pg};
const slack={team:'TEAM',app:'APP',channel:'CHAN',user:'USER',bot:'UBOT',signingSecret:'syntheticSigningKeyOnly'};
const base='/v1/runtime/tasks',text='长任务'.repeat(650);
const peer=fileURLToPath(new URL('../helpers/acp-followup-cap-peer.mjs',import.meta.url));

it.skipIf(!['darwin','linux'].includes(process.platform)).each(['SQLite','PGlite'])(
  '%s confirms the exact scoped device dispatch of a long signed IM task, without forwarding the request in its approval receipt',async backend=>{
    const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-device-launch-'))),directory=join(root,'home'),workspace=join(root,'work');
    const pg=backend==='PGlite'?new PGlite():undefined,db=pg?undefined:new DatabaseSync(':memory:');
    let host:Awaited<ReturnType<typeof enrollLocalRuntime>>|undefined,close:(()=>Promise<void>)|undefined;
    try{
      if(pg)await pg.exec(postgresRuntimeMigration);
      await initLocalToken(directory);await mkdir(workspace);await writeFile(join(root,'finish-1'),'ok');
      host=await enrollLocalRuntime({directory,tenant:'fixture',owner:'owner',port:0,slack,
        agent:{workspace:'sample',root:workspace,executable:await realpath(process.execPath),args:[peer,root,'normal']}});
      const {owner,ownerToken,localExecutionAvailable,bind,reconcileResult}=host;
      const options={owner,ownerToken,slack,localExecutionAvailable,driverId:'local-acp',hooks:{bind,reconcileResult,onText(){}}};
      const app=pg?createPostgresRuntimeApp({...options,store:pg}):createRuntimeApp({...options,db:db!});
      const http=await listenRuntimeLoopback(app);close=http.close;
      const port=new URL(http.url).port;
      const web=(path:string,body?:object,token=ownerToken)=>fetch(http.url+base+path,{method:body?'POST':'GET',
        headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
      const now=String(Math.floor(Date.now()/1000));
      const event=JSON.stringify({type:'event_callback',team_id:slack.team,api_app_id:slack.app,event_id:'EV99',
        event:{type:'app_mention',user:slack.user,channel:slack.channel,ts:now+'.000001',text:'<@UBOT> '+text}});
      const signature=createHmac('sha256',slack.signingSecret).update('v0:'+now+':'+event).digest('hex');
      expect((await fetch(http.url+'/v1/runtime/channels/slack/events',{method:'POST',headers:{'content-type':'application/json',
        'x-slack-request-timestamp':now,'x-slack-signature':'v0='+signature},body:event})).status).toBe(200);
      const {items}=await (await web('')).json();expect(items).toHaveLength(1);
      const taskId=items[0].id as string;
      const read=async()=>(await (await web('/'+taskId)).json()).task;
      const task=await read(),grant={approvalId:task.approval.id,actionDigest:task.approval.actionDigest},path='/'+taskId+'/approval';
      expect(task.externalRequest).toEqual({source:'slack',text});expect(Buffer.byteLength(text)).toBeGreaterThan(4096);
      const preflight=daemonRuntimePreflight(port,ownerToken),launch=daemonRuntimeLaunch(port,ownerToken);
      const wrong={...grant,actionDigest:'0'.repeat(64)};
      expect(await preflight([{taskId,...wrong}])).toEqual([]);
      expect(await launch(taskId,wrong)).toBe('refused');
      expect((await web(path+'?view=launch-receipt',{...grant,decision:'approve'},'bb'.repeat(32))).status).toBe(401);
      expect((await read()).approval.state).toBe('pending');
      expect(await preflight([{taskId,...grant}])).toEqual([taskId]);
      const scope={nodeId:'fixture',leaseId:randomUUID()},remoteTaskId=randomUUID();
      const config=parseRelayConfig({origin:'https://127.0.0.1',...scope,token:'ab'.repeat(32),port:Number(port),lastCommand:0,lastEvent:0,
        bindings:[{remoteTaskId,localTaskId:taskId,dispatch:grant,allowCancel:false}]});
      const launchSpy=vi.fn(launch),dispatch=scopedDeviceAction(config,daemonRuntimeStatus(port,ownerToken)!,launchSpy);
      expect(await dispatch({v:1,...scope,kind:'TASK_DISPATCH',seq:1,taskId:remoteTaskId},AbortSignal.timeout(4000))).toBe('accepted');
      expect(launchSpy).toHaveBeenCalledExactlyOnceWith(taskId,grant);
      await vi.waitFor(async()=>expect((await read()).state).toBe('succeeded'),{timeout:6000});
      // Request the already-committed decision explicitly to verify both public JSON
      // contracts. The relay itself did not retry and no extra execution is authorized.
      const action={...grant,decision:'approve'};
      const short=await web(path+'?view=launch-receipt',action);
      expect(short.headers.get('cache-control')).toBe('no-store');
      expect(await short.json()).toEqual({task:{id:taskId,state:'succeeded',cancellationRequested:false,
        approval:{id:grant.approvalId,actionDigest:grant.actionDigest,state:'approved'}}});
      expect((await (await web(path,action)).json()).task.externalRequest).toEqual({source:'slack',text});
      expect(await readFile(join(root,'observed'),'utf8')).toBe('prompt:'+text+'\n');
    }finally{
      try{await close?.();}finally{host?.close();db?.close();try{await pg?.close();}finally{await rm(root,{recursive:true,force:true});}}
    }
  });
