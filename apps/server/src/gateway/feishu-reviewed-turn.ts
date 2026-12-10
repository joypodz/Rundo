import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';
import type {Principal} from '@rundo/protocol';
import type {sqliteFeishuReviewedTurns} from '@rundo/db/feishu-followup-reviews';
import {localOwnerRequest} from './acp-options.ts';

type Store=ReturnType<typeof sqliteFeishuReviewedTurns>;
type Ticket=NonNullable<ReturnType<Store['preview']>>;
const preview=z.strictObject({mode:z.enum(['queue','steer'])});
const confirm=z.strictObject({action:z.literal('send-reviewed-feishu-turn-once'),digest:z.string().regex(/^[0-9a-f]{64}$/)});
export function feishuReviewedTurnRoutes(store:Store,owner:Principal,authenticate:(req:Request)=>Promise<Principal|undefined>,
  origin:()=>string|undefined,clock=Date.now){
  const app=new Hono(),tickets=new Map<string,Ticket>();
  app.use('*',async(c,next)=>{
    c.header('Cache-Control','no-store');const who=await authenticate(c.req.raw);
    if(who?.tenant!==owner.tenant||who.actor!==owner.actor)return c.json({error:'未授权'},401);
    if(new URL(c.req.url).origin!==origin()||!localOwnerRequest(c.req.raw,true))return c.json({error:'需要本机同源所有者'},403);
    return next();
  });
  app.use('*',bodyLimit({maxSize:1024,onError:c=>c.json({error:'请求过大'},413)}));
  app.post('/preview',async c=>{
    const mode=preview.safeParse(await c.req.json().catch(()=>null)),task=z.uuid().safeParse(c.req.param('task')),id=z.uuid().safeParse(c.req.param('review'));
    if(!mode.success||!task.success||!id.success)return c.json({error:'无效预览'},400);
    const t=store.preview(owner,id.data,task.data,mode.data.mode);
    if(!t)return c.json({error:'原会话不再接受此补充'},409);
    for(const [k,v] of tickets)if(v.expiresAt<=clock())tickets.delete(k);
    if(tickets.size>=32&&!tickets.has(t.digest))return c.json({error:'预览过多，请稍后重试'},429);
    tickets.set(t.digest,t);return c.json(t);
  });
  app.post('/confirm',async c=>{
    const parsed=confirm.safeParse(await c.req.json().catch(()=>null));if(!parsed.success)return c.json({error:'无效确认'},400);
    const t=tickets.get(parsed.data.digest);
    if(!t||t.taskId!==c.req.param('task')||t.id!==c.req.param('review')||c.req.raw.signal.aborted||!store.confirm(owner,t))return c.json({error:'未能核实此授权'},409);
    // A committed grant is not a delivery receipt. Replay is a read of that exact grant or fails closed.
    return c.json({authorized:true,digest:t.digest});
  });
  return app;
}
