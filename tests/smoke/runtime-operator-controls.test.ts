import {createHmac,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {sqliteOperatorControls} from '../../apps/server/src/runtime/operator-controls.ts';

it('persists owner-only controls, pauses new starts and acknowledges im without accepting a task',async()=>{
  const db=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},ownerToken='dd'.repeat(32);
  const slack={team:'T123',app:'A123',bot:'U123',user:'U222',channel:'C123',signingSecret:'SyntheticSlackSigningKey'};
  const bind=vi.fn(async()=>undefined);
  const runtime=createRuntimeApp({db,owner,ownerToken,driverId:'local-acp',slack,hooks:{bind,onText(){}}});
  const base='/v1/runtime/tasks',path=base+'/operator-controls';
  const headers={authorization:'Bearer rundo-owner-'+ownerToken,'content-type':'application/json'};
  const send=(url:string,body:object,method='POST')=>runtime.app.request(url,{method,headers,body:JSON.stringify(body)});
  const task=async(id:string)=>(await (await runtime.app.request(base+'/'+id,{headers})).json()).task;
  const incoming=(id:string)=>{
    const timestamp=String(Math.floor(Date.now()/1000)),body=JSON.stringify({type:'event_callback',
      team_id:slack.team,api_app_id:slack.app,event_id:id,event:{type:'app_mention',user:slack.user,
        channel:slack.channel,ts:'1700000000.000001',text:'<@U123> synthetic request'}});
    const signature='v0='+createHmac('sha256',slack.signingSecret).update('v0:'+timestamp+':'+body).digest('hex');
    return runtime.app.request('/v1/runtime/channels/slack/events',{method:'POST',body,headers:{
      'x-slack-request-timestamp':timestamp,'x-slack-signature':signature}});
  };
  const draft={revision:0,pauseStarts:true,pausedChannels:['slack']};
  try{
    expect((await runtime.app.request(path)).status).toBe(401);
    expect((await send(path,{...draft,pausedChannels:['feishu']},'PUT')).status).toBe(409);
    const saved=await send(path,draft,'PUT');
    expect(await saved.json()).toEqual({controls:{...draft,revision:1}});
    expect((await send(path,draft,'PUT')).status).toBe(409);
    const stored=sqliteOperatorControls(db);
    expect(await stored.read(owner)).toEqual({...draft,revision:1});
    expect(await stored.read({...owner,actor:'other'})).toEqual({revision:0,pauseStarts:false,pausedChannels:[]});
    expect((await incoming('EV100')).status).toBe(200);
    expect((await (await runtime.app.request(base,{headers})).json()).items).toHaveLength(0);
    const {task:submitted}=await (await send(base,{messageId:randomUUID(),text:'fixture work'})).json();
    const gate=submitted.approval;
    expect((await send(base+'/'+submitted.id+'/approval',{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'})).status).toBe(200);
    await runtime.pump();
    expect((await task(submitted.id)).state).toBe('queued');
    expect(bind).not.toHaveBeenCalled();
    expect((await send(path,{revision:1,pauseStarts:false,pausedChannels:[]},'PUT')).status).toBe(200);
    expect((await incoming('EV101')).status).toBe(200);
    expect((await (await runtime.app.request(base,{headers})).json()).items).toHaveLength(2);
    await runtime.pump();
    expect(bind).toHaveBeenCalledOnce();
  }finally{await runtime.close();db.close();}
});
