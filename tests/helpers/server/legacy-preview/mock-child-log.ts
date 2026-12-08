import {Hono,type Context,type Env} from '../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../apps/server/test-dependencies.ts';
import type {Principal} from '../../../../apps/server/test-dependencies.ts';

type Result<T>=T|Promise<T>;
type TraceRow={seq:number;kind:string;state:string};
type ReadFixture=(owner:Principal,id:string,after:number)=>Result<TraceRow[]|undefined>;
const limit=20;
const codes=Object.freeze({
  'state:queued':'queued','state:submitting':'attaching','state:running':'running',
  'state:cancel_requested':'cancel-request','state:cancelled':'cancelled','state:succeeded':'success',
  'state:failed':'failure','approval:pending':'review-wait','approval:approved':'review-approved',
  'approval:rejected':'review-rejected','approval:expired':'review-expired','approval:withdrawn':'review-withdrawn',
});
const cursor=z.string().regex(/^(0|[1-9][0-9]{0,15})$/).transform(Number).pipe(z.number().int().nonnegative());

export function mockChildLogRoutes<E extends Env>(owner:(c:Context<E>)=>Principal,read:ReadFixture){
  const app=new Hono<E>();
  app.get('/v1/mock/tasks/:id/child-log',async c=>{
    const id=z.uuid().safeParse(c.req.param('id')),query=cursor.safeParse(c.req.query('after')??'0');
    if(!query.success)return c.json({error:'无效游标'},400);
    if(!id.success)return c.json({error:'模拟子任务日志不存在'},404);
    const rows=await read(owner(c),id.data,query.data);
    if(!rows)return c.json({error:'模拟子任务日志不存在'},404);
    let next=query.data;
    const entries=[];
    // This projection can only emit fixed fixture facts. No provider output is read or accepted.
    for(const row of rows.slice(0,limit)){
      if(!Number.isSafeInteger(row.seq)||row.seq!==next+1)return c.json({error:'模拟日志序号不可续接'},409);
      const kind=row.kind==='snapshot'?'state':row.kind;
      const key=kind+':'+row.state;
      if(!Object.hasOwn(codes,key))return c.json({error:'模拟日志事件不可识别'},409);
      entries.push({seq:row.seq,code:codes[key as keyof typeof codes]});
      next=row.seq;
    }
    c.header('Cache-Control','no-store');
    return c.json({v:1,synthetic:true,entries,nextAfter:next,hasMore:rows.length>limit});
  });
  return app;
}
