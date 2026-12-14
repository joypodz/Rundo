import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,realpath,readFile,rm,copyFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {initLocalToken} from '../../../packages/protocol/src/local/token.ts';
import {createRuntimeApp} from '../../../apps/server/src/runtime/app.ts';
import {enrollLocalRuntime,type LocalRuntimeConfig} from '../../../apps/server/src/runtime/local-enrollment.ts';
import {createDevBrowserAccess} from '../../../apps/server/src/security/local-acceptance.ts';

export const localOwner={tenant:'test-tenant',actor:'test-owner'};
export const origin='http://127.0.0.1:18920';
export const routes='/v1/runtime/tasks';
export async function directoryLab(){
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-directory-'))),db=new DatabaseSync(':memory:');
  const directory=join(root,'state'),a=join(root,'primary-frames'),b=join(root,'other-frames');
  const runner=await realpath(process.execPath),peer=fileURLToPath(new URL('../acp-v2-selection-peer.mjs',import.meta.url));
  const alternate=join(root,'profile.mjs');
  await copyFile(peer,alternate);
  await initLocalToken(directory);
  const config={...{owner:localOwner.actor,tenant:localOwner.tenant},port:0,directory,
    agent:{root,workspace:'lab',executable:runner,args:[peer,'api-flow',a],label:'First ACP'},
    additionalAgents:[{id:'other',label:'第二个执行器',executable:runner,args:[alternate,'api-flow',b]}]};
  const frames=async(file:string)=>(await readFile(file,'utf8').catch(()=>'')).split('\n').filter(Boolean).map(s=>JSON.parse(s));
  async function start(registration:LocalRuntimeConfig=config,clock?:()=>number){
    const host=await enrollLocalRuntime(registration,'sqlite'),devBrowser=createDevBrowserAccess();
    const runtime=createRuntimeApp({db,owner:host.owner,ownerToken:host.ownerToken,driverId:'local-acp',browserAccess:devBrowser,clock,modelChat:host.modelChat,
      localExecutionAvailable:host.localExecutionAvailable,acpOptionSource:host.acpOptionSource,
      dingtalk:host.dingtalk,slack:host.slack,feishu:host.feishu,telegram:host.telegram,
      orchestration:host.orchestration?{workspace:host.workspace}:undefined,
      agentReadiness:host.agentReadiness,registeredAgents:host.registeredAgents,memoryWorkspace:host.memoryWorkspace,
      hooks:{selectedEnrollment:host.selectedEnrollment,bind:host.bind,onText(){},reconcileResult:host.reconcileResult}});
    const headers={authorization:'Bearer rundo-owner-'+host.ownerToken,origin,'sec-fetch-site':'same-origin','content-type':'application/json'};
    const call=(path:string,body?:unknown,extra:Record<string,string>={})=>runtime.app.request(origin+routes+path,
      {method:body===undefined?'GET':'POST',headers:{...headers,...extra},...(body===undefined?{}:{body:JSON.stringify(body)})});
    const get=async(path:string)=>(await call(path)).json();
    async function approve(id:string){
      const {task}=await get('/'+id);
      return call('/'+id+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'});
    }
    return {runtime,host,devBrowser,headers,call,get,approve,async close(){await runtime.close();host.close();}};
  }
  return {dir:root,db,start,config,alternate,primary:()=>frames(a),other:()=>frames(b),
    async close(){db.close();await rm(root,{recursive:true,force:true});}};
}
