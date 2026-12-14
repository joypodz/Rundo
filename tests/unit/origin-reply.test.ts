import {expect,it,vi} from 'vitest';
import {originReplyMode,privateReplyText,originReplyQueue,quickQuestion,answerQuickQuestion} from '../../packages/core/src/index.ts';
import {dingTalkFrame,dingTalkText} from '../../packages/channels/src/ingress/dingtalk.ts';
import {RuntimeDingTalkRegistration,dingTalkStreamUrl} from '../../apps/server/src/gateway/dingtalk.ts';
import {callback,dingConfig} from '../helpers/dingtalk-stream.ts';

it('answers short IM controls without forwarding authorization or swallowing a task',()=>{
  for(const input of ['批准','确认执行','/approve abc123','/stop a389c311','/cancel','拒绝'])
    expect(quickQuestion(input)).toBe('decision');
  for(const input of ['批准流程需要包含哪些步骤？','给我一份任务进度报告','修改 /status 的文案','在吗？\n部署一个新功能'])
    expect(quickQuestion(input)).toBeUndefined();
  expect(answerQuickQuestion('status',0,1)).toBe('当前会话有 1 项在处理。');
  expect(answerQuickQuestion('status',2,3)).toBe('当前会话有 2 项待批准，3 项在处理。');
});

it('keeps private answers opt-in and never upgrades group visibility',()=>{
  for(const channel of ['feishu','slack','dingtalk','telegram'] as const){
    expect(originReplyMode(channel,'direct')).toBe('manual');
    expect(originReplyMode(channel,'group','answer')).toBe('status');
    expect(originReplyMode(channel,'direct','answer')).toBe(channel==='slack'?'status':'answer');
  }
  const route={binding:'identity',audience:'direct' as const,mode:'answer' as const};
  const frames=[{seq:1,messageId:'progress',text:'checking...'}, {seq:2,messageId:'a',text:'已完成'}, {seq:3,messageId:'a',text:'。'}];
  const evidence={approved:true,state:'succeeded',verified:true,complete:true,singleTurn:true,frames};
  expect(privateReplyText(route,evidence)).toBe('已完成。');
  for(const change of [{mode:'manual' as const},{mode:'status' as const},{audience:'group' as const}])
    expect(privateReplyText({...route,...change},evidence)).toBeUndefined();
  for(const change of [{approved:false},{verified:false},{complete:false},{singleTurn:false},{state:'failed'},{frames:[]},
    {frames:frames.slice(1)},{frames:[frames[1],frames[0]]},{frames:[...frames,{seq:4,messageId:'progress',text:'last'}]}])
    expect(privateReplyText(route,{...evidence,...change})).toBeUndefined();
  for(const text of ['太长'.repeat(305),'','   ','text\0after','\ud800','password=private','Bearer private','<think>private</think>'])
    expect(privateReplyText(route,{...evidence,frames:[{seq:1,messageId:'a',text}]})).toBeUndefined();
});

it('does not let one blocked provider hold another or duplicate a running pass',async()=>{
  const hold=Promise.withResolvers<void>();
  const sent=vi.fn(async(channel:string)=>{if(channel==='dingtalk')await hold.promise;return undefined;});
  const q=originReplyQueue(['dingtalk','feishu'],sent);
  q.kick();await Promise.resolve();
  for(let i=0;i<100;i++)q.kick('dingtalk');
  expect(sent.mock.calls.map(call=>call[0])).toEqual(['dingtalk','feishu']);
  hold.resolve();await vi.waitFor(()=>expect(sent).toHaveBeenCalledTimes(3));
  await q.close();q.kick();await Promise.resolve();expect(sent).toHaveBeenCalledTimes(3);
});

it('filters Stream at the corporate, owner, room and explicit-mention boundaries before creating a task',()=>{
  const parse=(raw:string)=>dingTalkFrame(dingConfig,'installed',raw);
  const dm=parse(callback(1)),group=parse(callback(2,true));
  expect(dm).toMatchObject({kind:'accepted',event:{thread:'dm:cidPrivate==',messageId:'msg1==',text:'Burst-1'}});
  expect(group).toMatchObject({kind:'accepted',event:{thread:'group:cidTeam==',messageId:'msg2=='}});
  expect(JSON.stringify([dm,group])).not.toMatch(/senderNick|never-store|staff-owner|sessionWebhook|do-not-copy/);
  for(const override of [{senderStaffId:'other'},{senderCorpId:'wrong'},{chatbotCorpId:'wrong'},{senderId:'robot'},
    {conversationType:'3'},{msgtype:'image'},{conversationId:'cidNotAllowed=='},{isInAtList:false},{robotCode:'other'},
    {text:{content:'a\0b'}},{topicId:'private-topic'},{text:{content:'\ud800'}},{threadId:'subthread'}])
    expect(parse(callback(3,true,override))?.kind).toBe('ignored');
  expect(dingTalkFrame({...dingConfig,direct:false},'i',callback(4))?.kind).toBe('ignored');
  const ping=parse(JSON.stringify({type:'SYSTEM',headers:{topic:'ping',messageId:'ping-id'},data:'{"opaque":"echo"}'}));
  expect(ping?.kind==='ping'&&JSON.parse(ping.reply)).toMatchObject({headers:{messageId:'ping-id'},data:'{"opaque":"echo"}'});
  expect(parse(JSON.stringify({type:'SYSTEM',headers:{topic:'disconnect'},data:'{}'}))?.kind).toBe('disconnect');
  expect(parse('x'.repeat(65537))).toBeUndefined();
  expect(dingTalkText(dingConfig,'dm:cidPrivate==','hello').body).toMatchObject({userIds:['staff-owner']});
  expect(dingTalkText(dingConfig,'group:cidTeam==','hello').body).toMatchObject({openConversationId:'cidTeam=='});
  expect(()=>dingTalkText(dingConfig,'group:cidOther==','hello')).toThrow();
  expect(()=>RuntimeDingTalkRegistration.parse({...dingConfig,groups:[],direct:false})).toThrow();
  expect(()=>RuntimeDingTalkRegistration.parse({...dingConfig,groupNames:{'cidOther==':'项目'}})).toThrow();
  expect(()=>RuntimeDingTalkRegistration.parse({...dingConfig,groupNames:{'cidTeam==':'项目\n群'}})).toThrow();
  expect(()=>RuntimeDingTalkRegistration.parse({...dingConfig,groups:['cidA==','cidA==']})).toThrow();
});

it('opens only a provider WSS endpoint with a fresh ticket and no redirects or URL credentials',()=>{
  const ticket='test-fixture-ticket',pick=(endpoint:string)=>dingTalkStreamUrl({ticket,endpoint});
  expect(pick('wss://wss-open-connection.dingtalk.com:443/connect').searchParams.get('ticket')).toBe(ticket);
  for(const url of ['ws://stream.dingtalk.com/connect','wss://stream.dingtalk.com.invalid/connect',
    'wss://person@stream.dingtalk.com/connect','wss://localhost/connect','wss://a.dingtalk.com:8090/connect',
    'wss://stream.dingtalk.com/connect?ticket=old'])expect(()=>pick(url)).toThrow();
});

it('reserves one at a time, keeps two sends in flight, and closes without claiming more',async()=>{
  const release=Promise.withResolvers<void>(),seen:number[]=[];
  let next=0,claiming=0,peak=0;
  const q=originReplyQueue(['dingtalk'],async()=>{
    peak=Math.max(peak,++claiming);
    await Promise.resolve();claiming--;
    const n=++next;
    return async()=>{seen.push(n);if(n<3)await release.promise;};
  });
  q.kick();
  await vi.waitFor(()=>expect(seen).toEqual([1,2]));
  for(let i=0;i<30;i++)q.kick();
  const closing=q.close();
  release.resolve();await closing;
  expect(peak).toBe(1);expect(next).toBe(2);
  expect(seen).toEqual([1,2]);
});
