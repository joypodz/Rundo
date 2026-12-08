import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';

type Call=(path:string,data?:object)=>Promise<Response>;
type Task={id:string;state:string;approval?:{id:string;actionDigest:string;state:string}};
const marker='synthetic-hidden-log-prompt';

/** Creates only fixture records through the normal scoped preview API. */
export async function seedMockChildLog(call:Call,stage:(step:string)=>void=()=>{}){
  stage('测试根任务接单');
  const created=await call('/v1/tasks',{channel:'cli',installation:'fixture-log',thread:'fixture-log',
    messageId:randomUUID(),text:'synthetic child log parent'});
  assert.equal(created.status,201);
  const root=(await created.json() as {task:Task}).task;
  const approve=async(task:Task)=>{
    if(task.approval?.state!=='pending')return;
    const {status}=await call('/v1/tasks/'+task.id+'/approval',{approvalId:task.approval.id,
      actionDigest:task.approval.actionDigest,decision:'approve'});
    assert.equal(status,200);
  };
  stage('测试根任务获批并运行');
  await approve(root);
  const view=async(id:string)=>{
    const response=await call('/v1/tasks/'+id);
    assert.equal(response.status,200);
    return await response.json() as {task:Task;mockChildLog?:boolean};
  };
  const until=async(id:string,want:(value:Awaited<ReturnType<typeof view>>)=>boolean)=>{
    for(let i=0;i<120;i++){
      const result=await view(id);
      if(want(result))return result;
      if(['succeeded','failed','cancelled'].includes(result.task.state))break;
      await delay(20);
    }
    throw Error('original Mock child did not attach');
  };
  await until(root.id,v=>v.task.state==='running');
  stage('创建并核对子任务');
  const spawned=await call('/v1/tasks/'+root.id+'/children',{requestId:randomUUID(),prompt:marker});
  assert.equal(spawned.status,201);
  const {id:childId}=await spawned.json() as {id:string};
  assert.equal((await call('/v1/mock/tasks/'+childId+'/child-log')).status,404);
  stage('子任务获批并挂接原执行');
  await approve((await view(childId)).task);
  await until(childId,v=>v.mockChildLog===true);
  assert.equal((await call('/v1/mock/tasks/'+root.id+'/child-log')).status,404);
  return {rootId:root.id,childId,marker};
}
