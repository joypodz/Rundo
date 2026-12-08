import {Hono,type Context,type Env} from '../../../../apps/server/test-dependencies.ts';
import {z} from '../../../../apps/server/test-dependencies.ts';
import type {Principal} from '../../../../apps/server/test-dependencies.ts';

const channel=z.enum(['web','cli','vscode','github','feishu','slack','telegram']);
const admission=z.enum(['internal','signed-fixture','child','confirmed-plan','schedule']);
const approval=z.enum(['pending','approved','rejected','expired','withdrawn']);
const taskState=z.enum(['queued','submitting','running','cancel_requested','cancelled','failed','succeeded']);

const persisted=z.object({
  channel,admission,approval:approval.nullable(),state:taskState,originalAttached:z.boolean(),terminalRecorded:z.boolean(),
}).strict();
export type MockTaskProvenanceRow=z.input<typeof persisted>;

function format(row:MockTaskProvenanceRow){
  const phases={
    approval:row.approval??'not-recorded',
    execution:row.originalAttached?'attached':['submitting','running','cancel_requested'].includes(row.state)?'unconfirmed':'not-attached',
    result:row.terminalRecorded&&['cancelled','failed','succeeded'].includes(row.state)?row.state:'not-recorded',
  };
  return {v:1,mockOnly:true,source:{channel:row.channel,admission:row.admission},phases};
}

/** Read-only, comes from the authenticated ledger's allowlisted projection, never provider text. */
export function mockTaskProvenanceRoutes<E extends Env>(owner:(context:Context<E>)=>Principal,
  read:(who:Principal,id:string)=>unknown|Promise<unknown>){
  const app=new Hono<E>();
  app.get('/v1/mock/tasks/:id/provenance',async c=>{
    const id=z.uuid().safeParse(c.req.param('id'));
    if(!id.success)return c.json({error:'模拟任务不存在'},404);
    const saved=await read(owner(c),id.data);
    if(!saved)return c.json({error:'模拟任务不存在'},404);
    const row=persisted.safeParse(saved);
    if(!row.success)return c.json({error:'无法确认模拟任务追溯记录'},409);
    c.header('Cache-Control','no-store');
    return c.json(format(row.data));
  });
  return app;
}
