import {createHmac} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {runtimeSlackRoutes} from '../../apps/server/src/gateway/slack.ts';
const slot={user:'USER01',bot:'BOT01',team:'TEAM01',app:'APP01',channel:'CHAN01',signingSecret:'fixtureSigningSecret001',associationWorkspace:'project'};
const owner={tenant:'test',actor:'owner'},route='/v1/runtime/channels/slack/events';
const ts=String(Math.floor(Date.now()/1000)),stamp=ts+'.000001',raw='<@BOT01>  /review-rules   Check this.\nOne note.  ';
function env(text:string,extra:Record<string,unknown>={}){
  return {type:'event_callback',team_id:slot.team,api_app_id:slot.app,event_id:'EVENT01',
    event:{type:'app_mention',user:slot.user,channel:slot.channel,ts:stamp,text,...extra}};
}
function testHost(enabled=false){
  const ordinary=vi.fn(async()=>{}),observed=vi.fn(),root=vi.fn(async()=>{}),capture=vi.fn(async()=>{});
  const {app}=runtimeSlackRoutes(slot,owner,ordinary,undefined,observed,root,enabled?capture:undefined);
  const post=(source:ReturnType<typeof env>,bad=false)=>{
    const body=JSON.stringify(source),sig='v0='+createHmac('sha256',slot.signingSecret).update('v0:'+ts+':'+body).digest('hex');
    return app.request(route,{method:'POST',headers:{'x-slack-request-timestamp':ts,'x-slack-signature':bad?'v0='+'a'.repeat(64):sig},body});
  };
  return {ordinary,observed,root,capture,post};
}

it('reserves the private root command even with no handler and never delegates it to ordinary intake or association',async()=>{
  const h=testHost();
  for(const e of [env(raw),env(raw,{thread_ts:stamp}),env('<@BOT01> /review-rules'),env('<@BOT01> /review-rules\nwrong separator'),
    env('<@BOT01> /REVIEW-RULES check'),env('<@BOT01> /review-rules '+'测'.repeat(4500))]){
    expect(await(await h.post(e)).text()).toBe('ok');
  }
  expect(h.capture).not.toHaveBeenCalled();expect(h.ordinary).not.toHaveBeenCalled();expect(h.observed).not.toHaveBeenCalled();expect(h.root).not.toHaveBeenCalled();
  expect((await h.post(env('<@BOT01> normal'))).status).toBe(200);expect(h.root).toHaveBeenCalledTimes(1);expect(h.observed).toHaveBeenCalledTimes(1);
  expect((await h.post(env('<@BOT01> /review-rules-extra a normal command',{thread_ts:stamp}))).status).toBe(200);expect(h.ordinary).toHaveBeenCalledTimes(1);
});

it('emits only independently verified top-level requests to the private callback and does not silently retry ordinary intake',async()=>{
  const h=testHost(true);
  expect((await h.post(env(raw),true)).status).toBe(401);
  expect((await h.post({...env(raw),team_id:'OTHER'})).status).toBe(401);
  for(const invalid of [env(raw,{user:'OTHER'}),env(raw,{channel:'OTHER'}),env(raw,{thread_ts:stamp}),env(raw,{bot_id:'OTHER'}),env('<@OTHER> /review-rules secret')])
    expect((await h.post(invalid)).status).toBe(200);
  expect(h.capture).not.toHaveBeenCalled();
  expect(await(await h.post(env(raw))).text()).toBe('ok');
  expect(h.capture).toHaveBeenCalledExactlyOnceWith(owner,{installation:'slack-live-TEAM01-APP01',thread:'CHAN01:'+stamp,
    messageId:'EVENT01',rawText:raw,instruction:'Check this.\nOne note.'});
  h.capture.mockRejectedValueOnce(Error('untrusted private detail'));
  const failed=await h.post(env(raw));expect(failed.status).toBe(503);expect(await failed.text()).not.toContain('untrusted');
  expect(h.observed).not.toHaveBeenCalled();expect(h.ordinary).not.toHaveBeenCalled();expect(h.root).not.toHaveBeenCalled();
});
