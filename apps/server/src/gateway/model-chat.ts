import http,{Agent} from 'node:http';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';
import type {Principal} from '@rundo/protocol';
import {localOwnerRequest} from './acp-options.ts';

// An explicit, tagged, operator-selected model. No registry URLs, cloud tags, or implicit "latest".
const modelName=z.string().max(96).regex(/^[a-z0-9][a-z0-9._-]{0,47}:[a-z0-9][a-z0-9._-]{0,47}$/).refine(x=>!x.includes('cloud'));
export const LocalModelChat=z.strictObject({provider:z.literal('ollama'),model:modelName});
export type LocalModelChat=z.infer<typeof LocalModelChat>;
const bytes=(s:string)=>Buffer.byteLength(s,'utf8');
const printable=(s:string)=>!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(s)&&s.trim().length>0;
const messageText=(max:number)=>z.string().max(max).refine(s=>bytes(s)<=max&&printable(s));
const prior=z.strictObject({question:messageText(4096),answer:messageText(8192)});
const exchange=z.strictObject({model:modelName,history:z.array(prior).max(2),question:messageText(4096)})
  .refine(x=>bytes(x.question)+x.history.reduce((s,p)=>s+bytes(p.question)+bytes(p.answer),0)<=16_384);
const publicReply=z.object({model:z.string(),done:z.literal(true),done_reason:z.literal('stop'),message:z.object({
  role:z.literal('assistant'),content:messageText(8192),tool_calls:z.array(z.never()).max(0).optional(),
})});
const origin='http://127.0.0.1:11434';
const bad=()=>new Error('未收到可确认的模型回答');
/** A plain text exchange, not an Agent driver. Neither cookies, owner auth, environment proxy
 * settings, tools, task IDs nor workspace data are part of this one fixed-host HTTP request. */
async function reply(config:LocalModelChat,input:z.output<typeof exchange>,signal:AbortSignal,direct:Agent){
  const messages=input.history.flatMap(pair=>[{role:'user',content:pair.question},{role:'assistant',content:pair.answer}]);
  messages.push({role:'user',content:input.question});
  const body=JSON.stringify({model:config.model,messages,stream:false,think:false,options:{num_predict:768,num_ctx:4096}});
  const payload=await new Promise<Buffer>((resolve,reject)=>{
    const req=http.request(origin+'/api/chat',{method:'POST',agent:direct,signal,headers:{
      'content-type':'application/json','content-length':String(bytes(body)),accept:'application/json',
    }},res=>{
      res.on('error',reject);
      if(res.statusCode!==200||res.headers['content-type']?.split(';')[0]?.trim()!=='application/json'||
        res.headers['content-encoding']&&res.headers['content-encoding']!=='identity'){
        res.destroy();reject(bad());return;
      }
      const chunks:Buffer[]=[];let seen=0;
      res.on('data',(chunk:Buffer)=>{
        seen+=chunk.length;
        if(seen>32_768){res.destroy();reject(bad());return;}
        chunks.push(chunk);
      });
      res.on('end',()=>res.complete?resolve(Buffer.concat(chunks,seen)):reject(bad()));
    });
    req.on('error',reject);req.end(body);
  });
  const result=publicReply.safeParse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(payload)));
  if(!result.success||result.data.model!==config.model||signal.aborted||
    /<\s*\/?\s*(?:think(?:ing)?|analysis|reasoning)(?:\s|>|\/)/i.test(result.data.message.content))throw bad();
  // Only the public content is returned. Never expose thinking, tool arguments, raw errors, or usage.
  return result.data.message.content;
}
/** The listener's actual bound origin is checked in addition to owner auth and browser Origin.
 * No route takes a prompt from a device lease, channel, ACP proxy or unauthenticated setup page. */
export function localModelChatRoutes(config:LocalModelChat,owner:Principal,authenticate:(r:Request)=>Promise<Principal|undefined>,bound:()=>string|undefined){
  const frozen=Object.freeze(LocalModelChat.parse(config)),app=new Hono(),ending=new AbortController();
  const direct=new Agent({keepAlive:false,maxSockets:1});
  let busy=false;
  app.use('*',async(c,next)=>{
    c.header('Cache-Control','no-store');c.header('X-Content-Type-Options','nosniff');
    const who=await authenticate(c.req.raw);
    if(!who||who.actor!==owner.actor||who.tenant!==owner.tenant)return c.json({error:'未授权'},401);
    if(new URL(c.req.url).origin!==bound()||!localOwnerRequest(c.req.raw,c.req.method==='POST'))return c.json({error:'仅限本机同源访问'},403);
    return next();
  });
  app.use('*',bodyLimit({maxSize:65_536,onError:c=>c.json({error:'对话太长'},413)}));
  app.get('/',c=>c.json({provider:frozen.provider,model:frozen.model,destination:origin}));
  app.post('/',async c=>{
    if(c.req.header('content-type')?.split(';')[0]?.trim()!=='application/json')return c.json({error:'需要 JSON'},415);
    const input=exchange.safeParse(await c.req.json().catch(()=>null));
    if(!input.success)return c.json({error:'对话格式或长度无效'},400);
    if(input.data.model!==frozen.model)return c.json({error:'模型已变更，请重新连接并选择'},409);
    if(busy||ending.signal.aborted)return c.json({error:'模型正忙或已关闭'},503);
    busy=true;
    try{
      const signal=AbortSignal.any([ending.signal,c.req.raw.signal,AbortSignal.timeout(30_000)]);
      const answer=await reply(frozen,input.data,signal,direct);
      return c.json({answer,model:frozen.model});
    }catch{return c.json({error:'未收到可确认的模型回答；没有创建任务，也不会自动重试'},502);}
    finally{busy=false;}
  });
  return {app,close(){ending.abort();direct.destroy();}};
}
