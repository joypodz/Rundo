import {createHash,randomBytes} from 'node:crypto';
import {z} from 'zod';
import {acpWebContract,type AcpChoiceCatalog,type AcpSetting,type WebAcpRequest} from '@rundo/protocol/acp-web';
import type {Principal} from '@rundo/protocol';
import {AcpSelectionV1,acpPermission} from '@rundo/protocol/acp-selection';
import type {AcpEnrollment} from '@rundo/db';

// A well-shaped but unknown selection is still a 409 at the binding
// boundary. Discovery has no ticket yet, so reject invalid wire IDs earlier.
const key=z.string().min(1).max(128);
const option=z.strictObject({configId:key,value:key});
export const discoveryModel=option.refine(p=>acpWebContract().id(p.configId)&&acpWebContract().id(p.value));
export const WebAcpChoice=z.strictObject({catalogId:z.string().length(64).regex(/^[a-f0-9]+$/),model:option,effort:option.optional(),
  permission:acpPermission.optional(),fast:z.boolean().optional()});
const {same,catalog:projectCatalog}=acpWebContract();
export type AcpOptionSource=Readonly<AcpEnrollment&{
  agentLabel:string;codex?:boolean;current(who:Principal):boolean;adapterCurrent?():boolean;
  inspect(who:Principal,signal:AbortSignal,forModel?:AcpSetting):Promise<AcpChoiceCatalog|undefined>;
}>;
type Ticket={catalog:AcpChoiceCatalog;deadline:number;expiresAt:number;bound?:string};
export const sameAcpOrigin=(r:Request)=>{
  const origin=r.headers.get('origin'),site=r.headers.get('sec-fetch-site');
  return (site===null||site==='same-origin'||site==='none')&&(origin===null||origin===new URL(r.url).origin);
};
/** Browser-only owner actions must never accept a cross-site or public origin. */
export function localOwnerRequest(req:Request,write=false){
  const url=new URL(req.url);
  return (url.hostname==='127.0.0.1'||url.hostname==='[::1]'||url.hostname==='localhost')&&
    sameAcpOrigin(req)&&(!write||req.headers.get('origin')===url.origin);
}
export function webAcpCatalog(source:AcpOptionSource|undefined,owner:Principal,enrollment:AcpEnrollment|undefined,
  driver:string,clock:()=>number=Date.now){
  if(!source)return;
  const workspace=source.workspace,revision=source.configurationRevision,label=source.agentLabel;
  if(driver!=='local-acp'||enrollment?.workspace!==workspace||enrollment.configurationRevision!==revision||
    !/^[a-f0-9]{64}$/.test(revision)||!label||label.length>100)throw Error('模型选项未绑定到本机登记');
  const tickets=new Map<string,Ticket>(),ending=new AbortController();
  const allowed=(who:Principal)=>!ending.signal.aborted&&who.tenant===owner.tenant&&who.actor===owner.actor&&
    source.configurationRevision===revision&&source.workspace===workspace&&source.current(who);
  let busy=false,last=-Infinity,watermark=0;
  const now=()=>watermark=Math.max(watermark,clock());
  function prune(){
    for(const [id,item] of tickets)if(item.expiresAt<=now()||item.deadline<=performance.now())tickets.delete(id);
  }
  const codex=source.codex===true;
  // A stable namespace for display preferences. No credential, URL, path or
  // approval is ever issued to the browser as part of this description.
  const scope=createHash('sha256').update(JSON.stringify(['rundo/composer/1',owner.tenant,owner.actor,workspace,revision])).digest('hex');
  return {workspace,revision,codex,
    description(who:Principal){
      if(who.tenant!==owner.tenant||who.actor!==owner.actor||ending.signal.aborted)return;
      return {scope,primary:{label,revision,codex,available:allowed(who)}};
    },
    // The default model needs no discovery session before launch approval.
    // An unavailable mode is refused on the actual session before prompting.
    preset(who:Principal,request:{revision:string;permission:z.infer<typeof acpPermission>}){
      if(!codex||!allowed(who)||request.revision!==revision)return;
      return AcpSelectionV1.parse({v:1,configurationRevision:revision,permission:request.permission});
    },
    async discover(who:Principal,signal:AbortSignal,forModel?:AcpSetting){
      if(!allowed(who)||signal.aborted)return;
      if(busy||performance.now()-last<1_000)return 'busy' as const;
      busy=true;last=performance.now();prune();
      const stop=AbortSignal.any([signal,ending.signal,AbortSignal.timeout(codex?12_000:3500)]);
      try{
        const inspected=await source.inspect(who,stop,forModel);
        if(!inspected||!allowed(who)||stop.aborted)return;
        const catalogId=randomBytes(32).toString('hex'),expiresAt=now()+60_000;
        // Keep only a detached, immutable allowlist. An adapter may reuse its
        // own objects or include fields that do not belong on the Web surface.
        const catalog=projectCatalog({catalogId,expiresAt,agentLabel:label,models:inspected.models,
          efforts:inspected.efforts,effortModel:inspected.effortModel,
          ...(codex?{permissions:inspected.permissions??[],fast:inspected.fast}:{})});
        if(!catalog?.models.length||forModel&&!catalog.models.some(item=>item.current&&same(item,forModel)))return;
        if(tickets.size>=8){const oldest=tickets.keys().next().value;if(oldest)tickets.delete(oldest);}
        tickets.set(catalogId,{catalog,expiresAt,deadline:performance.now()+60_000});
        return catalog;
      }finally{busy=false;}
    },
    bind(who:Principal,messageId:string,input:WebAcpRequest){
      prune();
      const ticket=tickets.get(input.catalogId);
      if(!allowed(who)||!ticket)return;
      const {model,effort,permission,fast}=input,{catalog}=ticket;
      if(fast!==undefined&&(!codex||!permission||catalog.fast===undefined||
        !catalog.models.some(m=>m.current&&same(model,m))))return;
      if(permission!==undefined&&(!codex||!catalog.permissions?.includes(permission)))return;
      if(!catalog.models.some(x=>same(x,model))||effort&&(!same(model,catalog.effortModel)||
        !catalog.efforts.some(x=>same(x,effort))))return;
      const choice=AcpSelectionV1.safeParse({v:1,configurationRevision:revision,model,...(effort?{effort}:{}),
        ...(permission?{permission}:{}),...(fast===undefined?{}:{fast})});
      if(!choice.success)return;
      // Reserve before yielding: exact retries are harmless, but this token cannot authorize
      // a different task or selection, even if the first HTTP response was lost.
      const bound=JSON.stringify([messageId,choice.data]);
      if(ticket.bound!==undefined&&ticket.bound!==bound)return;
      ticket.bound=bound;
      return choice.data;
    },
    close(){ending.abort();tickets.clear();},
  };
}
