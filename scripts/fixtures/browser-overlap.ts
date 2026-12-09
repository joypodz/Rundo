import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import type {Server} from 'node:http';
import {createRequire} from 'node:module';
import {MockDriver} from '../../tests/helpers/agent-drivers/in-memory-driver.ts';
import {Ledger} from '../../tests/helpers/server/data/index.ts';
import {WebChannelSource} from '../../tests/helpers/protocol/preview.ts';
import {ControlPlane} from '../../tests/helpers/server/legacy-preview/control-plane.ts';
import {isLocalPreviewRequest} from '../../apps/server/src/security/loopback.ts';

const owner={tenant:'browser-overlap-fixture',actor:'owner'};
export const overlapInput='synthetic-browser-task-B';
const sentinel='synthetic-browser-private-A';
const require=createRequire(new URL('../../apps/server/package.json',import.meta.url));

/** Test-only detector. A stays running until the verifier explicitly releases its original Mock execution. */
export async function startSyntheticOverlap(failFirstDetail:boolean){
  if(process.env.RUNDO_WEB_ASSETS!=='built')throw Error('浏览器并行夹具要求构建版资产');
  const {makeApp}=await import('../../tests/helpers/server/legacy-preview/app.ts');
  const {serve}=require('@hono/node-server') as {serve(input:{
    fetch(request:Request):Response|Promise<Response>;hostname:string;port:number;
  }):Server};
  const ledger=new Ledger(':memory:'),token=randomBytes(32).toString('hex'),driver=new MockDriver();
  const api=new ControlPlane(ledger,driver,'preview-mock',()=>900_000,true);
  let server:Server|undefined;
  const close=async()=>{
    if(server){
      const closed=once(server,'close');server.close();server.closeAllConnections();
      await closed;
    }
    ledger.close();
  };
  try{
    const first=api.receive(owner,{...WebChannelSource,messageId:randomUUID(),text:sentinel}).task;
    const gate=first.approval!;
    api.approve(owner,first.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    const original=await api.tick(owner,first.id);
    if(original?.state!=='running'||!original.externalId)throw Error('Mock A 未启动');
    const originalExecution=original.externalId;
    let accepted:string|undefined,submissions=0,details=0,syntheticErrors=0,follows=0;
    const app=makeApp(api,req=>req.headers.get('authorization')==='Bearer '+token?owner:undefined);
    let port=0;
    server=serve({hostname:'127.0.0.1',port:0,fetch:async req=>{
      if(!isLocalPreviewRequest(req,port))return new Response('Local preview only',{status:403});
      if(req.headers.get('authorization')!=='Bearer '+token)return app.fetch(req);
      const path=new URL(req.url).pathname;
      if(req.method==='GET'&&path==='/v1/tasks/'+first.id+'/events')follows++;
      if(req.method==='GET'&&accepted&&path==='/v1/tasks/'+accepted){
        details++;
        if(failFirstDetail&&details===1){
          syntheticErrors++;
          return Response.json({error:'synthetic detail unavailable'},{status:503,headers:{'Cache-Control':'no-store'}});
        }
      }
      const response=await app.fetch(req);
      if(req.method==='POST'&&path==='/v1/tasks'){
        submissions++;
        if(response.status===201){
          const value=await response.clone().json() as {task?:{id?:string}};
          accepted=value.task?.id;
        }
      }
      return response;
    }});
    if(!server.listening)await once(server,'listening');
    const address=server.address();
    if(!address||typeof address==='string')throw Error('Mock no loopback address');
    port=address.port;
    const snapshot=()=>{
      const b=accepted?ledger.get(owner,accepted):undefined;
      const a=ledger.get(owner,first.id);
      return {accepted,submissions,details,syntheticErrors,follows,starts:driver.starts,
        originalExecutionPreserved:a?.externalId===originalExecution,
        originalState:a?.state,cancelAsked:Boolean(a?.cancelPending),
        acceptedState:b?.state,independentApproval:Boolean(b?.approval?.state==='pending'&&b.approval.id!==gate.id),
        sameSource:b?.channel===WebChannelSource.channel&&b.installation===WebChannelSource.installation&&b.thread===WebChannelSource.thread,
        correctInput:b?.text===overlapInput};
    };
    return {origin:'http://127.0.0.1:'+port,token,first:first.id,sentinel,snapshot,
      async release(){driver.finish(originalExecution);await api.tick(owner,first.id);},close};
  }catch(error){await close();throw error;}
}
