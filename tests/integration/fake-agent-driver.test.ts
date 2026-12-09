import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {FakeAgentDriver,type FakeDriverEvent,type FakeScenario} from '../../packages/agent-drivers/test/fake-agent-driver.ts';

const owner={tenant:'fixture',actor:'owner'},token='ab'.repeat(32);
const route='/v1/runtime/tasks';
const payload={text:'集成测试请求'};
function harness(scenario:FakeScenario){
  const events:FakeDriverEvent[]=[];
  const driver=new FakeAgentDriver({scenario,onEvent:event=>events.push(event)});
  const start=vi.spyOn(driver,'start');
  const db=new DatabaseSync(':memory:');
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'hosted-fixture',
    hostedPlugin:{name:'fixture',driver}});
  const request=(path:string,body?:object,auth=true)=>runtime.app.request(path,{
    method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,
    headers:{...(auth?{authorization:'Bearer rundo-owner-'+token}:{}),'content-type':'application/json'},
  });
  async function submit(){
    const message={...payload,messageId:randomUUID()};
    const response=await request(route,message);
    expect(response.status).toBe(201);
    const {task}=await response.json() as {task:{id:string;state:string;approval:{id:string;state:string;actionDigest:string}}};
    expect(task).toMatchObject({state:'queued',approval:{state:'pending'}});
    expect((await request(route,message)).status).toBe(200);
    expect(await runtime.pump()).toBe(0);
    expect(start).not.toHaveBeenCalled();
    const path=route+'/'+task.id;
    const decision={approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'};
    expect((await request(path+'/approval',decision,false)).status).toBe(401);
    expect((await request(path+'/approval',decision)).status).toBe(200);
    expect(await runtime.pump()).toBe(1);
    expect(start).toHaveBeenCalledExactlyOnceWith(
      {runId:task.id,idempotencyKey:task.id+':start',prompt:payload.text},owner);
    return path;
  }
  async function assertReceipt(path:string,state:string,executionSummary?:string){
    expect((await request(path,undefined,false)).status).toBe(401);
    const response=await request(path);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({task:{state,
      ...(executionSummary!==undefined?{executionSummary}:{})}});
  }
  async function close(){try{await runtime.close();}finally{db.close();}}
  return {events,driver,runtime,close,submit,assertReceipt};
}

it('approves, runs, and returns a single echoed receipt through Hono and SQLite',async()=>{
  const fixture=harness('stream');
  try{
    const path=await fixture.submit();
    await fixture.runtime.pump();
    await fixture.assertReceipt(path,'running');
    expect(fixture.events).toEqual([{externalId:'fixture-1',kind:'text',text:'收到：'}]);
    await fixture.runtime.pump();
    expect(fixture.events.at(-1)).toMatchObject({kind:'text',text:payload.text});
    await fixture.runtime.pump();
    await fixture.assertReceipt(path,'succeeded','收到：'+payload.text);
    expect(await fixture.runtime.pump()).toBe(0);
  }finally{await fixture.close();}
});

it('awaits a separate fake tool approval after the owner has approved execution',async()=>{
  const fixture=harness('approval');
  try{
    const path=await fixture.submit();
    await fixture.runtime.pump();
    await fixture.runtime.pump();
    expect(fixture.events).toEqual([{externalId:'fixture-1',kind:'approval',operation:'read',path:'approval.txt'}]);
    await fixture.assertReceipt(path,'running');
    fixture.driver.respondToApproval('fixture-1',true);
    await fixture.runtime.pump();
    await fixture.assertReceipt(path,'succeeded','模拟工具操作已批准');
  }finally{await fixture.close();}
});

it.each([
  ['artifact','succeeded','模拟产物：fixture.txt'],
  ['failure','failed','模拟执行失败'],
  ['timeout','failed','模拟执行超时'],
] as const)('records the fake %s result without provider access',async(scenario,state,summary)=>{
  const fixture=harness(scenario);
  try{
    const path=await fixture.submit();
    for(let pass=0;pass<3;pass++)await fixture.runtime.pump();
    await fixture.assertReceipt(path,state,summary);
    if(scenario==='artifact')expect(fixture.events).toMatchObject([{kind:'artifact',path:'fixture.txt',contents:'模拟产物\n'}]);
  }finally{await fixture.close();}
});
