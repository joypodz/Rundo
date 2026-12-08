import {createHmac,timingSafeEqual} from 'node:crypto';
import {Hono,type Context,type Env} from '../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../apps/server/test-dependencies.ts';
import {Conflict,type Ledger} from '../../../../apps/server/test-dependencies.ts';
import {MockCompletionIntent,MockTransportEvent,type Principal} from '../../../../apps/server/test-dependencies.ts';

const window=300_000;
type AcceptStatus=Ledger['acceptMockAgentStatus'];
type MockStatusResult=ReturnType<AcceptStatus>;
type MockStatusLedger={acceptMockAgentStatus(...args:Parameters<AcceptStatus>):MockStatusResult|Promise<MockStatusResult>};
export function mockAgentStatusRoutes<E extends Env>(who:(c:Context<E>)=>Principal,
  ledger:MockStatusLedger,secret:string,clock=Date.now,{completionOnly=false}:{completionOnly?:boolean}={}){
  if(!/^[a-f0-9]{64}$/.test(secret))throw Error('RUNDO_MOCK_AGENT_SECRET 必须是 64 位小写十六进制');
  const key=Buffer.from(secret,'hex'),app=new Hono<E>();
  const receive=(preCompletion:boolean)=>async(c:Context<E>)=>{
    const id=z.uuid().safeParse(c.req.param('id'));
    if(!id.success)return c.json({error:'模拟执行不存在'},404);
    const time=c.req.header('x-rundo-agent-time')??'',signed=c.req.header('x-rundo-agent-signature')??'';
    if(!/^[1-9][0-9]{0,15}$/.test(time)||!Number.isSafeInteger(Number(time))||
      Math.abs(clock()-Number(time))>window||!/^v1=[a-f0-9]{64}$/.test(signed))
      return c.json({error:'模拟执行回调认证无效'},401);
    const raw=new Uint8Array(await c.req.arrayBuffer());
    if(!raw.byteLength||raw.byteLength>4096)return c.json({error:'模拟执行回调大小无效'},400);
    const digest=createHmac('sha256',key).update((preCompletion?'rundo/mock-completion/v1\n':'rundo/mock-agent/v1\n')+id.data+'\n'+time+'\n').update(raw).digest();
    if(!timingSafeEqual(digest,Buffer.from(signed.slice(3),'hex')))return c.json({error:'模拟执行回调认证无效'},401);
    let frame:unknown;
    try{frame=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{return c.json({error:'模拟执行回调格式无效'},400);}
    const event=preCompletion?MockCompletionIntent.safeParse(frame):MockTransportEvent.safeParse(frame);
    if(!event.success)return c.json({error:'模拟执行回调格式无效'},400);
    const data='operation' in event.data?{externalId:event.data.externalId,seq:event.data.seq,state:'succeeded' as const}:event.data;
    try{
      const result=await ledger.acceptMockAgentStatus(who(c),id.data,data,preCompletion);
      return result?c.json(result,'completion' in result?202:200):c.json({error:'模拟执行不存在'},404);
    }catch(error){
      if(error instanceof Conflict)return c.json({error:error.message},409);
      return c.json({error:'暂时无法记录模拟执行状态'},503);
    }
  };
  if(!completionOnly)app.post('/v1/mock/tasks/:id/agent-callback',receive(false));
  app.post('/v1/mock/tasks/:id/request-completion',receive(true));
  return app;
}
