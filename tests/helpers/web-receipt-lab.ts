import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {initLocalToken} from '../../packages/protocol/src/local/token.ts';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';
import {openPrivateRuntimeDb} from '../../apps/server/src/runtime/local.ts';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';

type Receipt={duplicate:boolean;executionAvailability:string;task:{id:string;state:string;approval:{id:string;state:string;actionDigest:string}}};
const base='/v1/runtime/tasks';
const bounded=<T>(work:Promise<T>,why:string)=>new Promise<T>((resolve,reject)=>{
  // Deadlock watchdog only, not a latency assertion or a simulated provider response.
  const timer=setTimeout(()=>reject(Error(why)),15_000);
  work.then(resolve,reject).finally(()=>clearTimeout(timer));
});

/** Real HTTP, owner auth, file-backed SQLite and an enrolled ACP stdio child. The only
 * synthetic boundaries are the peer's foreground completion and an independent readiness request. */
export async function withWebReceiptLab<T>(run:(lab:Awaited<ReturnType<typeof prepare>>)=>Promise<T>){
  const cwd=await realpath(await mkdtemp(join(tmpdir(),'rundo-receipt-proof-')));
  try{
    const lab=await prepare(cwd);
    try{return await run(lab);}finally{await lab.close();}
  }finally{await rm(cwd,{recursive:true,force:true});}
}
async function prepare(cwd:string){
  const home=join(cwd,'home'),workspace=join(cwd,'workspace'),release=join(cwd,'release');
  await mkdir(workspace,{mode:0o700});await initLocalToken(home);
  const host=await enrollLocalRuntime({directory:home,owner:'owner',tenant:'fixture',port:0,agent:{workspace:'default',root:workspace,
    executable:await realpath(process.execPath),args:[fileURLToPath(new URL('./acp-busy-receipt-peer.mjs',import.meta.url)),release]}});
  const db=await openPrivateRuntimeDb(home),entered=Promise.withResolvers<void>(),probeEntered=Promise.withResolvers<void>(),
    probeRelease=Promise.withResolvers<void>();
  const binds:string[]=[];
  let holding=false,probeHolding=false,finalObserved=false;
  const app=createRuntimeApp({db,owner:host.owner,ownerToken:host.ownerToken,driverId:'local-acp',localExecutionAvailable:host.localExecutionAvailable,
    agentReadiness:async(who,signal)=>{
      probeHolding=true;probeEntered.resolve();
      try{await probeRelease.promise;return await host.agentReadiness(who,signal);}finally{probeHolding=false;}
    },
    hooks:{selectedEnrollment:host.selectedEnrollment,async bind(who,task){binds.push(task.id);return host.bind(who);},
      onText(frame){if(frame.text==='holding before final reply'){holding=true;entered.resolve();}},
      async reconcileResult(req,evidence){const result=await host.reconcileResult(req,evidence);if(result)finalObserved=true;return result;}}});
  const listener=await listenRuntimeLoopback(app);
  const request=(path:string,body?:unknown)=>fetch(listener.url+base+path,{method:body===undefined?'GET':'POST',
    headers:{authorization:'Bearer rundo-owner-'+host.ownerToken,'content-type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15_000)});
  const get=async(id:string)=>(await (await request('/'+id)).json() as {task:Receipt['task']}).task;
  const approve=async(task:Receipt['task'])=>assert.equal((await request('/'+task.id+'/approval',
    {approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'})).status,200);
  async function submit(input={messageId:randomUUID(),text:'synthetic receipt sample'},expectDuplicate=false){
    const start=performance.now(),response=await request('',input),receipt=await response.json() as Receipt;
    const elapsedMs=performance.now()-start; // Includes loopback, auth, SQLite commit and full JSON body.
    assert.equal(response.status,expectDuplicate?200:201);
    assert.equal(receipt.duplicate,expectDuplicate);assert.ok(receipt.task.id);assert.ok(receipt.task.approval.actionDigest);
    return {input,receipt,elapsedMs};
  }
  let busyId:string|undefined,probe:Promise<Response>|undefined;
  return {submit,get,approve,binds,app,url:listener.url,localTestToken:host.ownerToken,
    async blockWorker(){
      const {receipt}=await submit({messageId:randomUUID(),text:'synthetic blocked worker'});
      busyId=receipt.task.id;await approve(receipt.task);
      await bounded(entered.promise,'ACP worker did not reach the controlled barrier');
      assert.equal((await get(busyId)).state,'running');
    },
    workerStillBlocked(){return holding&&!finalObserved;},
    async releaseWorker(){
      assert.ok(busyId);holding=false;await writeFile(release,'release');
      const id=busyId;
      await bounded((async()=>{while((await get(id)).state!=='succeeded'){await app.pump();await pause(10);}})(),'ACP worker did not settle');
      assert.equal(finalObserved,true);
    },
    async revokeLastNodeAndBlockProbe(){
      // Replacing the registered workspace identity revokes it; keeping the old name or an
      // old successful task does not entitle the router to launch on the previous node.
      await rename(workspace,join(cwd,'former-workspace'));await mkdir(workspace,{mode:0o700});
      assert.equal(host.localExecutionAvailable(host.owner),false);
      probe=request('/agent-readiness',{});
      void probe.catch(()=>{}); // The harness explicitly awaits this request at release/cleanup.
      await bounded(probeEntered.promise,'Independent readiness barrier not reached');
    },
    probeStillBlocked(){return probeHolding;},
    async releaseProbe(){probeRelease.resolve();if(probe)assert.equal((await probe).status,200);},
    async close(){
      try{await writeFile(release,'release');probeRelease.resolve();await probe?.catch(()=>{});}
      finally{host.close();try{await listener.close();}finally{db.close();}}
    }};
}
