'use strict';
const http=require('node:http');
const idPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digestPattern=/^[a-f0-9]{64}$/;
const readOnlyStates=new Set(['queued','cancelled','running','submitting','cancel_requested','succeeded','failed']);

function ask(path,token,port,body,signal){
  if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token)||!Number.isInteger(port)||port<1||port>65535)
    return Promise.reject(Error('Invalid local Mock connection'));
  const data=body===undefined?undefined:JSON.stringify(body);
  const timeout=AbortSignal.timeout(3500);
  return new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port,path,method:data===undefined?'GET':'POST',
      signal:signal?AbortSignal.any([signal,timeout]):timeout,headers:{authorization:'Bearer '+token,
        ...(data===undefined?{}:{'content-type':'application/json','content-length':Buffer.byteLength(data)})}},
    async res=>{
      try{
        if(res.statusCode!==200)throw Error();
        const chunks=[];let size=0;
        for await(const chunk of res){
          size+=chunk.length;if(size>65536)throw Error();
          chunks.push(chunk);
        }
        resolve(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))));
      }catch{reject(Error('Local Mock approval unavailable'));}
      finally{res.destroy();}
    });
    req.on('error',()=>reject(Error('Local Mock approval unavailable')));req.end(data);
  });
}
async function readMockApproval(id,token,port=8787,signal){
  if(typeof id!=='string'||!idPattern.test(id))throw Error('Invalid local Mock task ID');
  const capabilities=await ask('/v1/mock/capabilities',token,port,undefined,signal);
  if(capabilities?.mode!=='mock-only'||capabilities.realProviders!==false)throw Error('Not a local Mock API');
  const {task}=await ask('/v1/tasks/'+id,token,port,undefined,signal);
  if(task?.id!==id||task.state!=='queued')return undefined;
  const gate=task.approval;
  if(gate?.state!=='pending'||!idPattern.test(gate.id)||!digestPattern.test(gate.actionDigest)||
    !Number.isSafeInteger(gate.expiresAt)||gate.expiresAt<=Date.now())return undefined;
  return {id,approvalId:gate.id,actionDigest:gate.actionDigest};
}
async function decideMockApproval(gate,decision,token,port=8787,signal){
  if(!gate||!idPattern.test(gate.id)||!idPattern.test(gate.approvalId)||!digestPattern.test(gate.actionDigest)||
    !['approve','reject'].includes(decision))throw Error('Invalid local Mock approval');
  // Recheck the safety boundary, then submit the original action digest; the server owns the atomic check.
  const capabilities=await ask('/v1/mock/capabilities',token,port,undefined,signal);
  if(capabilities?.mode!=='mock-only'||capabilities.realProviders!==false)throw Error('Not a local Mock API');
  signal?.throwIfAborted();
  const {task}=await ask('/v1/tasks/'+gate.id+'/approval',token,port,{
    decision,approvalId:gate.approvalId,actionDigest:gate.actionDigest,
  },signal);
  const expected=decision==='approve'?'approved':'rejected';
  if(task?.id!==gate.id||!readOnlyStates.has(task.state)||task.approval?.state!==expected)throw Error('Local Mock approval unconfirmed');
  return {id:task.id,state:task.state,approval:expected};
}
const terminalStates=new Set(['succeeded','failed','cancelled']);
async function readMockCancellation(id,token,port=8787,signal){
  if(typeof id!=='string'||!idPattern.test(id))throw Error('Invalid local Mock task ID');
  const caps=await ask('/v1/mock/capabilities',token,port,undefined,signal);
  if(caps?.mode!=='mock-only'||caps.realProviders!==false||caps.driver?.cancellation!==true)
    throw Error('Not a cancellable local Mock API');
  const {task}=await ask('/v1/tasks/'+id,token,port,undefined,signal);
  if(task?.id!==id||!readOnlyStates.has(task.state))throw Error('Local Mock task unavailable');
  return {id,state:task.state,requested:!terminalStates.has(task.state)&&(task.state==='cancel_requested'||task.cancelPending===1)};
}
async function cancelMockTask(id,token,port=8787,signal){
  // Read back the exact task after confirmation; do not write to a switched or non-Mock API.
  const current=await readMockCancellation(id,token,port,signal);
  if(current.requested||terminalStates.has(current.state))return current;
  signal?.throwIfAborted();
  const {task}=await ask('/v1/tasks/'+id+'/cancel',token,port,{},signal);
  const pending=task?.state==='cancel_requested'||(task?.state==='submitting'&&task.cancelPending===1);
  if(task?.id!==id||(!pending&&!terminalStates.has(task.state)))throw Error('Local Mock cancellation unconfirmed');
  return {id,state:task.state,requested:pending};
}

const diffPath=(taskId,artifactId)=>'/v1/tasks/'+taskId+'/artifacts/'+artifactId+'/mock-review';
function diffValue(result,taskId,artifactId){
  const review=result?.review;
  if(result?.applied!==false||result.mockOnly!==true||review?.taskId!==taskId||review.artifactId!==artifactId||
    !idPattern.test(review.id)||!digestPattern.test(review.actionDigest)||
    !['pending','approved','rejected','expired'].includes(review.state))throw Error('Local Mock diff review unconfirmed');
  return {id:review.id,taskId,artifactId,state:review.state,actionDigest:review.actionDigest};
}
async function openMockDiffReview(taskId,artifactId,token,port=8787,signal){
  if(!idPattern.test(taskId)||!idPattern.test(artifactId))throw Error('Invalid Mock diff reference');
  const caps=await ask('/v1/mock/capabilities',token,port,undefined,signal);
  if(caps?.mode!=='mock-only'||caps.realProviders!==false||caps.storage!=='sqlite')throw Error('Not a local Mock diff reviewer');
  signal?.throwIfAborted();
  return diffValue(await ask(diffPath(taskId,artifactId),token,port,{},signal),taskId,artifactId);
}
async function completeMockDiffReview(review,decision,token,port=8787,signal){
  if(!review||!idPattern.test(review.id)||!idPattern.test(review.taskId)||!idPattern.test(review.artifactId)||
    !digestPattern.test(review.actionDigest)||!['approved','rejected'].includes(decision))throw Error('Invalid Mock diff review');
  const caps=await ask('/v1/mock/capabilities',token,port,undefined,signal);
  if(caps?.mode!=='mock-only'||caps.realProviders!==false||caps.storage!=='sqlite')throw Error('Not a local Mock diff reviewer');
  signal?.throwIfAborted();
  const final=diffValue(await ask(diffPath(review.taskId,review.artifactId)+'/decision',token,port,{
    reviewId:review.id,actionDigest:review.actionDigest,decision,
  },signal),review.taskId,review.artifactId);
  if(final.id!==review.id||final.actionDigest!==review.actionDigest||final.state!==decision)throw Error('Local Mock diff review unconfirmed');
  return {state:final.state,applied:false};
}
module.exports={readMockApproval,decideMockApproval,openMockDiffReview,completeMockDiffReview,readMockCancellation,cancelMockTask};
