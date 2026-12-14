import {source,owner,driver,temp,until} from './base.mjs'
import {writeFile,readFile,mkdir,realpath} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
const {enrollLocalRuntime}=await source('apps/server/src/runtime/local-enrollment.ts')
const {openPrivateRuntimeDb}=await source('apps/server/src/runtime/local.ts')
const {initLocalToken}=await source('packages/protocol/src/local/token.ts')
const {createRuntimeApp}=await source('apps/server/src/runtime/app.ts')
const {listenRuntimeLoopback}=await source('apps/server/src/runtime/loopback.ts')
const {memoryStateBus,stateBusWorkerWake}=await source('packages/core/src/index.ts')

// A real loopback runtime with fresh file-backed SQLite and one synthetic stdio adapter.
export async function withLocalPeers(run,{history=0,dialogue=false,sendReview=false,telegram}={}){
  return temp(async dir=>{
    const home=join(dir,'home'),root=join(dir,'workspace')
    await initLocalToken(home)
    await mkdir(root)
    const host=await enrollLocalRuntime({tenant:owner.tenant,owner:owner.actor,port:0,directory:home,telegram,agent:{
      workspace:'demo',root,executable:await realpath(process.execPath),
      args:[fileURLToPath(new URL(dialogue?'./dialogue-peer.mjs':'./hold-peer.mjs',import.meta.url)),dir]
    }},'sqlite')
    const wake=stateBusWorkerWake(memoryStateBus())
    const db=await openPrivateRuntimeDb(home)
    const app=createRuntimeApp({db,owner,ownerToken:host.ownerToken,driverId:driver,onCommittedWork:wake.publish,telegram:host.telegram,
      ...(sendReview?{acpOptionSource:host.acpOptionSource}:{}),
      localExecutionAvailable:host.localExecutionAvailable,
      hooks:{selectedEnrollment:host.selectedEnrollment,bind:host.bind,exclusiveWorkspaceReady:host.exclusiveWorkspaceReady,
        onText(){},reconcileResult:host.reconcileResult}})
    if(history){
      const {seed}=await import('./seed.mjs')
      seed(db,{history})
    }
    const faults=[]
    const server=await listenRuntimeLoopback(app,0,err=>faults.push(err),wake)
    const request=async (path,body)=>{
      const res=await fetch(server.url+'/v1/runtime/tasks'+path,{method:body?'POST':'GET',
        headers:{authorization:'Bearer rundo-owner-'+host.ownerToken,'content-type':'application/json'},
        body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(5000)})
      assert.ok(res.ok,'http '+res.status)
      return (await res.json()).task
    }
    const create=async text=>request('',{messageId:randomUUID(),text})
    const approve=async t=>request('/'+t.id+'/approval',{decision:'approve',approvalId:t.approval.id,actionDigest:t.approval.actionDigest})
    const events=async()=>JSON.parse('['+(await readFile(dir+'/wire','utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e})).trim().split('\n').join(',')+']')
    const seen=async what=>until(async()=>(await events()).find(e=>e.what===what),what)
    const state=async(t,want)=>until(async()=>(await request('/'+t.id)).state===want,want)
    try{
      const changes=()=>Number(db.prepare('SELECT total_changes() AS n').get().n)
      return await run({dir,create,approve,events,seen,state,request,faults,origin:server.url,token:host.ownerToken,changes})
    }catch(e){console.error({events:await events(),states:db.prepare('SELECT state FROM runtime_tasks').all(),faults});throw e}
    finally{
      await writeFile(dir+'/release','done')
      host.close()
      try{await server.close()}finally{db.close()}
    }
  })
}
