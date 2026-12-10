import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {Principal} from '@rundo/protocol';
import type {AcpEnrollment} from '@rundo/db';
import type {SqliteRuntimeLedger} from '@rundo/db/runtime-ledger';
import {sameAcpOrigin,type AcpOptionSource} from './acp-options.ts';

type Inspection=NonNullable<ReturnType<SqliteRuntimeLedger['inspectAcpRetry']>>;
type Store={ [K in 'inspectAcpRetry'|'createPendingAcpRetry']:(...args:Parameters<SqliteRuntimeLedger[K]>)=>
  ReturnType<SqliteRuntimeLedger[K]>|Promise<ReturnType<SqliteRuntimeLedger[K]>> };
export const retryConfirmInput=z.strictObject({action:z.literal('create-pending-retry'),
  expiresAt:z.number().int().safe().positive(),digest:z.string().regex(/^[a-f0-9]{64}$/)});
const ttl=180_000;
export function localRetryRequest(req:Request,write=false){
  const url=new URL(req.url);
  return (url.hostname==='127.0.0.1'||url.hostname==='[::1]'||url.hostname==='localhost')&&
    sameAcpOrigin(req)&&(!write||req.headers.get('origin')===url.origin);
}
export function webAcpRetry(store:Store,owner:Principal,source:AcpOptionSource|undefined,pin:AcpEnrollment|undefined,
  exitPin:AcpEnrollment|undefined,clock=Date.now){
  if(!source||!pin||!exitPin||source.workspace!==pin.workspace||source.configurationRevision!==pin.configurationRevision||
    exitPin.workspace!==pin.workspace||exitPin.configurationRevision!==pin.configurationRevision)return;
  const enrollment=Object.freeze({...pin}),identity=Object.freeze({...owner});
  function current(who:Principal){try{return who.actor===identity.actor&&who.tenant===identity.tenant&&source!.current(who)===true;}catch{return false;}}
  async function inspect(who:Principal,id:string){
    if(!current(who))return;
    try{const item=await store.inspectAcpRetry(who,id,enrollment);return current(who)?item:undefined;}
    catch{return;}
  }
  const digest=(item:Inspection,until:number)=>{
    const p=item.proof;
    // A review fingerprint, not a login token or launch grant. The owner must still authenticate;
    // confirmation re-reads durable proof and the new task independently requires start approval.
    return createHash('sha256').update(JSON.stringify(['rundo/retry-review/1',p.tenant,p.owner,p.workspace,
      p.configurationRevision,p.taskId,p.externalId,p.retirementId,p.approvalId,p.actionDigest,until])).digest('hex');
  };
  async function status(who:Principal,id:string){
    const item=await inspect(who,id);
    return item?.kind==='ready'?{state:'available' as const}:item?.kind==='existing'?
      {state:'existing' as const,taskId:item.receipt.taskId}:undefined;
  }
  async function preview(who:Principal,id:string){
    const item=await inspect(who,id);
    if(item?.kind==='existing')return {state:'existing' as const,taskId:item.receipt.taskId};
    if(!item)return;
    const expiresAt=clock()+ttl;
    return {state:'preview' as const,expiresAt,digest:digest(item,expiresAt),text:item.text,
      model:item.selection.model,effort:item.selection.effort};
  }
  async function submit(who:Principal,id:string,input:z.infer<typeof retryConfirmInput>,signal:AbortSignal){
    const item=await inspect(who,id),now=clock();
    if(!item||signal.aborted||!Number.isSafeInteger(now)||input.expiresAt<=now||input.expiresAt>now+ttl||
      digest(item,input.expiresAt)!==input.digest||!current(who))return;
    const p=item.proof;
    const result=await store.createPendingAcpRetry(who,id,enrollment,{action:'prepare-new-approval',approvalId:p.approvalId,
      actionDigest:p.actionDigest,retirementId:p.retirementId,externalId:p.externalId});
    return result&&{state:'existing' as const,taskId:result.taskId,created:result.created};
  }
  return Object.freeze({status,preview,submit});
}
