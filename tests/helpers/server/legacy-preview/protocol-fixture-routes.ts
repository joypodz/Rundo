import {Hono,type Context,type Env} from '../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../apps/server/test-dependencies.ts';
import {Conflict,type Task} from '../../../../apps/server/test-dependencies.ts';
import {formatMockApprovalCard} from '../../../../apps/server/test-dependencies.ts';
import {parseTelegramThread} from '../../../../apps/server/test-dependencies.ts';
import {mockResultCard} from '../../../../apps/server/test-dependencies.ts';
import {ChannelCardAction,ProtocolFixtureSources,TerminalRunState,type ApprovalDecision,type Principal,type PreviewReceiptScope} from '../../../../apps/server/test-dependencies.ts';
import type {makeProtocolFixture} from './protocol-fixture.ts';
import {scopedChannelProgress,type ChannelProgressStore} from './channel-progress.ts';
import {parseEventCursor} from '../../../../apps/server/src/task-events.ts';
import {RedisIngressUnavailable} from '../../../../apps/server/src/redis-ingress.ts';

type Maybe<T>=T|Promise<T>;
type Receipts={
  mockReceipts(who:Principal,thread:string,source:PreviewReceiptScope):Maybe<unknown[]>;
  reviewMockReceipts(who:Principal,thread:string,source:PreviewReceiptScope):Maybe<unknown[]>;
  ackMockReceipt(who:Principal,thread:string,id:string,source:PreviewReceiptScope):Maybe<{id:string;duplicate:boolean}|undefined>;
};
type Approvals=ChannelProgressStore&{
  mockPendingApprovals(who:Principal,thread:string,source:PreviewReceiptScope):Maybe<unknown[]>;
  get(who:Principal,taskId:string):Maybe<Task|undefined>;
  decideApproval(who:Principal,id:string,input:ApprovalDecision):Maybe<Task|undefined>;
  scopedMockChannelResult(who:Principal,id:string,thread:string,source:PreviewReceiptScope):
    Maybe<{state:'succeeded'|'failed';summary:string}|undefined>;
};
const selection=ChannelCardAction;
const supportedProvider=(name:string,githubEnabled:boolean):name is keyof typeof ProtocolFixtureSources=>
  Object.hasOwn(ProtocolFixtureSources,name)&&(name!=='github'||githubEnabled);
const thread=(name:string,value:unknown):value is string=>typeof value==='string'&&
  (name==='telegram'?Boolean(parseTelegramThread(value)):
    name==='github'?/^github-71001:(41|42)$/.test(value):/^[A-Za-z0-9_-]{1,62}:[A-Za-z0-9_.-]{1,65}$/.test(value));
const acknowledgement=z.strictObject({thread:z.string().max(128),id:z.string().regex(/^[0-9a-f-]{36}:terminal$/)});

export function protocolFixtureRoutes<E extends Env>(principal:(c:Context<E>)=>Principal,
  fixture:ReturnType<typeof makeProtocolFixture>,receipts:Receipts,approvals:Approvals,fragmentFixture?:ReturnType<typeof makeProtocolFixture>){
  const app=new Hono<E>();
  const provider=(name:string):name is keyof typeof ProtocolFixtureSources=>supportedProvider(name,fixture.githubEnabled);
  const progress=scopedChannelProgress(approvals);
  app.get('/v1/mock/channels/:provider/tasks/:id/events',async c=>{
    const name=c.req.param('provider'),sourceThread=c.req.query('thread'),id=z.uuid().safeParse(c.req.param('id'));
    if(!provider(name))return c.json({error:'模拟渠道不存在'},404);
    if(!id.success||!thread(name,sourceThread))return c.json({error:'模拟渠道任务或线程格式无效'},400);
    const query=c.req.query('after'),replay=c.req.header('Last-Event-ID');
    const after=parseEventCursor(query??replay??'0');
    if(after===undefined||(query!==undefined&&replay!==undefined&&query!==replay))return c.json({error:'无效游标'},400);
    const result=await progress(principal(c),ProtocolFixtureSources[name],sourceThread,id.data,after,c.req.raw.signal);
    if(result.kind==='missing')return c.json({error:'原渠道线程内没有此任务'},404);
    if(result.kind==='busy')return c.json({error:'模拟状态流连接太多'},429);
    c.header('Content-Type','text/event-stream; charset=utf-8');
    c.header('X-Content-Type-Options','nosniff');
    return c.body(result.body);
  });
  for(const download of [false,true]){
    const route='/v1/mock/channels/:provider/tasks/:id/result'+(download?'/attachment':'');
    app.get(route,async c=>{
      const name=c.req.param('provider'),sourceThread=c.req.query('thread'),id=z.uuid().safeParse(c.req.param('id'));
      const missing=()=>c.json({error:'原渠道线程内没有此模拟结果'},404);
      if((name!=='slack'&&name!=='feishu')||!id.success||!thread(name,sourceThread))return missing();
      try{
        const result=await approvals.scopedMockChannelResult(principal(c),id.data,sourceThread,ProtocolFixtureSources[name]);
        if(!result)return missing();
        const card=mockResultCard(result.summary);
        c.header('Cache-Control','private, no-store');
        c.header('X-Content-Type-Options','nosniff');
        c.header('Referrer-Policy','no-referrer');
        c.header('Content-Security-Policy',"default-src 'none'; sandbox");
        if(download){
          if(card.kind!=='attachment')return missing();
          c.header('Content-Disposition','attachment; filename="'+card.name+'"');
          return c.text(result.summary);
        }
        const path='/v1/mock/channels/'+name+'/tasks/'+id.data+'/result/attachment?thread='+encodeURIComponent(sourceThread);
        return c.json({v:1,mockOnly:true,taskId:id.data,state:result.state,result:
          card.kind==='inline'?card:{...card,path}});
      }catch{return c.json({error:'暂时无法读取模拟结果'},503);}
    });
  }

  const intake=(handler:ReturnType<typeof makeProtocolFixture>)=>async(c:Context<E>)=>{
    const name=c.req.param('provider')??'';
    if(!supportedProvider(name,handler.githubEnabled))return c.json({error:'模拟渠道不存在'},404);
    try{
      const result=await handler(name,principal(c),new Uint8Array(await c.req.arrayBuffer()),key=>c.req.header(key)??'');
      if(result.kind==='unauthenticated')return c.json({error:'模拟渠道认证无效'},401);
      if(result.kind==='invalid')return c.json({error:'模拟渠道事件格式无效'},400);
      if(result.kind==='ignored'||result.kind==='approval')return c.body(null,204);
      if(result.kind==='challenge')return c.json({challenge:result.challenge});
      if(result.kind==='control-unavailable')return c.json({error:'当前模拟渠道不支持停止指令'},409);
      if(result.kind==='control-missing')return c.json({error:'原渠道线程内没有此任务'},404);
      if(result.kind==='controlled')return c.json({
        action:'stop',taskId:result.taskId,state:result.state,duplicate:result.duplicate,
      });
      if(result.kind==='buffered')return c.json({groupId:result.groupId,dueAt:result.dueAt,
        taskId:result.taskId,duplicate:result.duplicate},202);
      return c.json({id:result.id,duplicate:result.duplicate},result.duplicate?200:201);
    }catch(error){
      if(error instanceof Conflict)return c.json({error:error.message},409);
      if(error instanceof RedisIngressUnavailable){
        c.header('Retry-After','1');
        return c.json({error:'模拟渠道接单暂不可用，请重试同一消息'},503);
      }
      return c.json({error:'暂时无法接收模拟渠道事件'},503);
    }
  };
  app.get('/v1/mock/channels/:provider/preview',async c=>{
    const name=c.req.param('provider'),id=c.req.query('thread');
    if(!provider(name))return c.json({error:'模拟渠道不存在'},404);
    if(!thread(name,id))return c.json({error:'模拟渠道线程格式无效'},400);
    const source=ProtocolFixtureSources[name],who=principal(c);
    const taskId=z.object({taskId:z.uuid()});
    const pending=taskId.extend({expiresAt:z.number().int().positive()}).array().max(25);
    const ready=taskId.extend({state:TerminalRunState}).array().max(50);
    const review=taskId.extend({taskState:TerminalRunState,attempts:z.number().int().min(1).max(100)}).array().max(50);
    try{
      const [approvalsWaiting,localReceipts,reviewRequired]=await Promise.all([
        approvals.mockPendingApprovals(who,id,source),receipts.mockReceipts(who,id,source),receipts.reviewMockReceipts(who,id,source),
      ]);
      return c.json({v:1,mockOnly:true,provider:name,thread:id,pending:pending.parse(approvalsWaiting),
        ready:ready.parse(localReceipts),review:review.parse(reviewRequired)});
    }catch{return c.json({error:'暂时无法读取原线程预览'},503);}
  });
  app.post('/v1/mock/channels/:provider',intake(fixture));
  if(fragmentFixture)app.post('/v1/mock/channels/:provider/fragments',intake(fragmentFixture));
  app.get('/v1/mock/channels/:provider/receipts',async c=>{
    const name=c.req.param('provider'),id=c.req.query('thread');
    if(!provider(name))return c.json({error:'模拟渠道不存在'},404);
    if(!thread(name,id))return c.json({error:'模拟渠道线程格式无效'},400);
    try{return c.json({messages:await receipts.mockReceipts(principal(c),id,ProtocolFixtureSources[name])});}
    catch{return c.json({error:'暂时无法读取模拟回执'},503);}
  });
  app.get('/v1/mock/channels/:provider/receipts/review',async c=>{
    const name=c.req.param('provider'),id=c.req.query('thread');
    if(!provider(name))return c.json({error:'模拟渠道不存在'},404);
    if(!thread(name,id))return c.json({error:'模拟渠道线程格式无效'},400);
    try{return c.json({review:await receipts.reviewMockReceipts(principal(c),id,ProtocolFixtureSources[name])});}
    catch{return c.json({error:'暂时无法读取待核对回执'},503);}
  });
  app.post('/v1/mock/channels/:provider/receipts/ack',async c=>{
    const name=c.req.param('provider');
    if(!provider(name))return c.json({error:'模拟渠道不存在'},404);
    try{
      const {thread:id,id:receiptId}=acknowledgement.parse(await c.req.json());
      if(!thread(name,id))return c.json({error:'模拟渠道线程格式无效'},400);
      const saved=await receipts.ackMockReceipt(principal(c),id,receiptId,ProtocolFixtureSources[name]);
      return saved?c.json(saved):c.json({error:'模拟回执不存在或不可确认'},404);
    }catch(error){
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟回执格式无效'},400);
      return c.json({error:'暂时无法确认模拟回执'},503);
    }
  });
  app.get('/v1/mock/channels/:provider/approvals',async c=>{
    const name=c.req.param('provider'),id=c.req.query('thread'),format=c.req.query('format');
    if(!provider(name))return c.json({error:'模拟渠道不存在'},404);
    if(!thread(name,id))return c.json({error:'模拟渠道线程格式无效'},400);
    if(format!==undefined&&format!=='card')return c.json({error:'模拟审批输出格式无效'},400);
    try{
      const rows=await approvals.mockPendingApprovals(principal(c),id,ProtocolFixtureSources[name]);
      return format==='card'?c.json({cards:rows.map(row=>formatMockApprovalCard(name,id,row))}):
        c.json({approvals:rows});
    }catch{return c.json({error:'暂时无法读取模拟审批'},503);}
  });
  app.post('/v1/mock/channels/:provider/approvals/decide',async c=>{
    const name=c.req.param('provider');
    if(!provider(name))return c.json({error:'模拟渠道不存在'},404);
    try{
      const {thread:id,taskId,...decision}=selection.parse(await c.req.json());
      if(!thread(name,id))return c.json({error:'模拟渠道线程格式无效'},400);
      const owner=principal(c),source=ProtocolFixtureSources[name],task=await approvals.get(owner,taskId);
      if(!task?.approval||task.thread!==id||task.channel!==source.channel||task.installation!==source.installation)
        return c.json({error:'模拟审批不在原渠道线程'},404);
      // Scope is immutable after intake; the storage method still checks the
      // supplied ID, digest, expiry and previous decision in its transaction.
      const saved=await approvals.decideApproval(owner,taskId,decision);
      return saved?.approval?c.json({taskId,state:saved.approval.state}):c.json({error:'模拟审批不存在'},404);
    }catch(error){
      if(error instanceof Conflict)return c.json({error:error.message},409);
      if(error instanceof z.ZodError||error instanceof SyntaxError)return c.json({error:'模拟审批格式无效'},400);
      return c.json({error:'暂时无法记录模拟审批'},503);
    }
  });
  return app;
}
