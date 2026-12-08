import {createHmac,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime-app.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime-ledger.ts';

it('accepts only the verified registered Slack sender, then keeps the exact original request pending for the owner',async()=>{
  const owner={tenant:'fixture',actor:'owner'},token='da'.repeat(32),db=new DatabaseSync(':memory:');
  const signingSecret='syntheticFixtureSecret1234';
  const slack={team:'TEAM01',app:'APP01',user:'U001',bot:'UBOT1',channel:'CHAN01',signingSecret};
  const bind=vi.fn(async()=>undefined);
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',slack,hooks:{bind,onText(){}}});
  const ledger=new SqliteRuntimeLedger(db),route='/v1/runtime/channels/slack/events',base='/v1/runtime/tasks';
  const ts=String(Math.trunc(Date.now()/1000));
  const fixture={type:'event_callback',team_id:slack.team,api_app_id:slack.app,event_id:'EV00001',
    event:{type:'app_mention',user:slack.user,channel:slack.channel,ts:ts+'.000000',
      thread_ts:ts+'.000001',text:'<@UBOT1> original synthetic request'}};
  const sig=(body:string,timestamp=ts)=>'v0='+createHmac('sha256',signingSecret).update('v0:'+timestamp+':'+body).digest('hex');
  const post=(value:object,signature?:string,timestamp=ts)=>{
    const body=JSON.stringify(value);
    return runtime.app.request(route,{method:'POST',body,headers:{'x-slack-request-timestamp':timestamp,
      'x-slack-signature':signature??sig(body,timestamp),'content-type':'application/json'}});
  };
  const get=(path=base)=>runtime.app.request(path,{headers:{authorization:'Bearer rundo-owner-'+token}});
  try{
    expect(await (await post({type:'url_verification',challenge:'synthetic verify'})).text()).toBe('synthetic verify');
    expect((await post(fixture,'v0='+'f'.repeat(64))).status).toBe(401);
    expect((await post(fixture,undefined,String(Number(ts)-301))).status).toBe(401);
    expect((await post({...fixture,team_id:'OTHER'})).status).toBe(401);
    expect((await post({...fixture,event:{...fixture.event,user:'U002'}})).status).toBe(200);
    expect((await post({...fixture,event:{...fixture.event,channel:'CHAN02'}})).status).toBe(200);
    expect(await (await get()).json()).toEqual({items:[]});
    expect(await (await post(fixture)).text()).toBe('ok');
    expect(await (await post(fixture)).text()).toBe('ok');
    expect((await post({...fixture,event:{...fixture.event,text:'<@UBOT1> changed payload'}})).status).toBe(503);
    const payload=await (await get()).json() as {items:{id:string;attention:string;source:string}[]};
    expect(payload.items).toHaveLength(1);
    expect(payload.items[0]).toMatchObject({state:'queued',source:'slack',attention:'task'});
    expect(JSON.stringify(payload)).not.toContain('original synthetic request');
    const id=payload.items[0]!.id,detail=await (await get(base+'/'+id)).json();
    expect(detail).toMatchObject({task:{externalRequest:{source:'slack',text:'original synthetic request'}}});
    expect(ledger.get(owner,id)).toMatchObject({thread:slack.channel+':'+fixture.event.thread_ts});
    expect(await runtime.pump()).toBe(0);
    expect(bind).not.toHaveBeenCalled();
    const other=ledger.receive(owner,{channel:'slack',installation:'other-installation',thread:'other',messageId:randomUUID(),text:'other'},'local-acp').task;
    expect((await get(base+'/'+other.id)).status).toBe(404);
  }finally{await runtime.close();db.close();}
});
