import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {makeRuntimeTaskRoutes} from '../../apps/server/src/runtime-task-routes.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime-ledger.ts';

it('freezes only scoped and hand-saved memories into a Web approval and keeps receipt idempotent',async()=>{
  const database=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},other={...owner,actor:'other'};
  const ledger=new SqliteRuntimeLedger(database);
  const config={driverId:'local-acp',ledger,async authenticate(req:Request){
    if(req.headers.get('authorization')==='fixture-owner')return owner;
    if(req.headers.get('authorization')==='fixture-other')return other;
  }};
  const app=makeRuntimeTaskRoutes({...config,memories:{store:ledger,workspace:'scope-one'}});
  const request=(path:string,body?:object,auth='fixture-owner')=>app.request('/v1/runtime/tasks'+path,{
    method:body?'POST':'GET',headers:{authorization:auth,'content-type':'application/json'},
    body:body?JSON.stringify(body):undefined,
  });
  try{
    expect((await request('/memories',undefined,'untrusted')).status).toBe(401);
    expect((await makeRuntimeTaskRoutes(config).request('/v1/runtime/tasks/memories',
      {headers:{authorization:'fixture-owner'}})).status).toBe(404);
    ledger.addMemoryRule(other,'scope-one','other owner rule');
    ledger.addMemoryRule(owner,'scope-two','other workspace rule');
    const added=await request('/memories',{body:'saved synthetic preference'});
    expect(added.status).toBe(201);
    const {rule}=await added.json();
    const input={messageId:randomUUID(),text:'new task'};
    const accepted=await request('',input);
    expect(accepted.status).toBe(201);
    const {task}=await accepted.json();
    const preview=await (await request('/'+task.id)).json();
    const text=preview.task.promptReview.text;
    expect(text).toContain('saved synthetic preference');
    expect(text).not.toMatch(/other owner rule|other workspace rule/);
    expect(preview.task.promptReview.actionDigest).toBe(task.approval.actionDigest);
    expect((await request('/memories/'+rule.id+'/remove',{},'fixture-other')).status).toBe(404);
    expect((await request('/memories/'+rule.id+'/remove',{})).status).toBe(200);
    const replay=await request('',input);
    expect(replay.status).toBe(200);
    expect((await replay.json()).task.id).toBe(task.id);
    expect((await request('',{...input,text:'changed'})).status).toBe(409);
    const {task:next}=await (await request('',{...input,messageId:randomUUID()})).json();
    expect((await (await request('/'+next.id)).json()).task.promptReview.text).toBe('new task');
  }finally{database.close();}
});
