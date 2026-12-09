import {createHmac,randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {mapFixtureOrigins} from '../helpers/msw-loopback.ts';
import {expect,it} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';

it('allows only the mapped Slack owner to decide the confirmed card and fences conflicting retries',async()=>{
  const now=Date.now(),ownerToken=randomBytes(32).toString('hex'),owner={tenant:'fixture',actor:'owner'};
  const slack={team:'T123',app:'A123',bot:'U123',user:'U222',channel:'C123',signingSecret:'SyntheticSlackSigningKey',
    directApproval:true,statusToken:'xoxb-'+'fixture'.repeat(5),statusCardUrl:'https://rundo.example.test/'};
  const db=new DatabaseSync(':memory:');
  const runtime=createRuntimeApp({db,owner,ownerToken,driverId:'local-acp',slack,clock:()=>now,
    hooks:{async bind(){return undefined;},onText(){}}});
  const root='1700000000.000001',cardTs='1700000001.000002',scope='/v1/runtime/tasks';
  const requested:Array<{body:string;parsed:{blocks:{elements?:{value?:string}[]}[]}}>=[],server=setupServer(
    http.post('http://127.0.0.1:19101/api/chat.postMessage',async({request})=>{
      const body=await request.text();requested.push({body,parsed:JSON.parse(body)});
      return HttpResponse.json({ok:true,channel:slack.channel,ts:cardTs,message:{thread_ts:root}});
    }));
  server.listen({onUnhandledFrame:'error'});
  const restoreFetch=mapFixtureOrigins(new Map([['https://slack.com','http://127.0.0.1:19101']]));
  const ownerHeaders={authorization:'Bearer rundo-owner-'+ownerToken,'content-type':'application/json'};
  const signed=(route:string,body:string,type:string,offset=0,corrupt=false)=>{
    const timestamp=String(Math.floor(now/1000)+offset);
    const sig='v0='+createHmac('sha256',slack.signingSecret).update('v0:'+timestamp+':'+body).digest('hex');
    return runtime.app.request('/v1/runtime/channels/slack/'+route,{method:'POST',body,
      headers:{'content-type':type,'x-slack-request-timestamp':timestamp,'x-slack-signature':corrupt?'v0='+'0'.repeat(64):sig}});
  };
  try{
    const intake={type:'event_callback',team_id:slack.team,api_app_id:slack.app,event_id:'EV123',
      event:{type:'app_mention',user:slack.user,channel:slack.channel,ts:root,text:'<@U123> 私有指令'}};
    expect((await signed('events',JSON.stringify(intake),'application/json')).status).toBe(200);
    const list=await (await runtime.app.request(scope,{headers:ownerHeaders})).json() as {items:{id:string}[]};
    const id=list.items[0].id;
    const detail=async()=>await (await runtime.app.request(scope+'/'+id,{headers:ownerHeaders})).json() as {
      task:{approval:{id:string;actionDigest:string;state:string}}};
    const gate=(await detail()).task.approval;
    const data={type:'block_actions',api_app_id:slack.app,user:{id:slack.user},team:{id:slack.team},channel:{id:slack.channel},
      container:{type:'message',channel_id:slack.channel,message_ts:cardTs},message:{user:slack.bot,ts:cardTs,thread_ts:root}};
    const choose=(action:'approve'|'reject',value:string,override:Record<string,unknown>={},offset=0,corrupt=false)=>signed('actions',
      new URLSearchParams({payload:JSON.stringify({...data,...override,actions:[{type:'button',block_id:'rundo_start_review_v1',
        action_id:'rundo_'+action+'_start',value}]})}).toString(),'application/x-www-form-urlencoded',offset,corrupt);
    expect((await choose('approve',id+'.'+'0'.repeat(64))).status).toBe(409);
    const sent=await runtime.app.request(scope+'/'+id+'/send-approval-notice',{method:'POST',headers:ownerHeaders,
      body:JSON.stringify({approvalId:gate.id,actionDigest:gate.actionDigest})});
    expect(sent.status).toBe(200);
    expect(requested).toHaveLength(1);
    expect(requested[0].body).not.toContain('私有指令');
    expect(requested[0].body).not.toContain(gate.actionDigest);
    const [,yes,no]=requested[0].parsed.blocks[1].elements!;
    expect((await choose('approve',yes.value!,{user:{id:'U999'}})).status).toBe(403);
    expect((await choose('approve',yes.value!,{message:{...data.message,thread_ts:'1700000001.000001'}})).status).toBe(409);
    expect((await choose('approve',yes.value!,{},-360)).status).toBe(401);
    expect((await choose('approve',yes.value!,{},0,true)).status).toBe(401);
    expect((await choose('reject',yes.value!)).status).toBe(409);
    expect((await detail()).task.approval.state).toBe('pending');
    expect((await choose('approve',yes.value!)).status).toBe(200);
    expect((await choose('approve',yes.value!)).status).toBe(200);
    expect((await choose('reject',no.value!)).status).toBe(409);
    expect((await detail()).task.approval.state).toBe('approved');
    expect(requested).toHaveLength(1);
  }finally{restoreFetch();server.close();await runtime.close();db.close();}
});
