import {randomBytes} from 'node:crypto';
import {z} from 'zod';
import type {AcpChoiceCatalog} from '@rundo/agent-drivers/node';
import type {Principal} from '@rundo/protocol';
import {AcpSelectionV1} from '@rundo/protocol/acp-selection';
import type {AcpEnrollment} from '@rundo/db';

const option=z.strictObject({configId:z.string().min(1).max(128),value:z.string().min(1).max(128)});
export const WebAcpChoice=z.strictObject({catalogId:z.string().length(64).regex(/^[a-f0-9]+$/),model:option,effort:option.optional()});
type Choice=z.infer<typeof WebAcpChoice>;
export type AcpOptionSource=Readonly<AcpEnrollment&{
  agentLabel:string;current(who:Principal):boolean;
  inspect(who:Principal,signal:AbortSignal):Promise<AcpChoiceCatalog|undefined>;
}>;
type Ticket={catalog:AcpChoiceCatalog;deadline:number;expiresAt:number;bound?:string};
const same=(a:{configId:string;value:string},b?:{configId:string;value:string})=>a.configId===b?.configId&&a.value===b.value;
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
  return {workspace,
    async discover(who:Principal,signal:AbortSignal){
      if(!allowed(who)||signal.aborted)return;
      if(busy||performance.now()-last<1_000)return 'busy' as const;
      busy=true;last=performance.now();prune();
      const stop=AbortSignal.any([signal,ending.signal,AbortSignal.timeout(3500)]);
      try{
        const catalog=await source.inspect(who,stop);
        if(!catalog?.models.length||!allowed(who)||stop.aborted)return;
        const catalogId=randomBytes(32).toString('hex'),expiresAt=now()+60_000;
        if(tickets.size>=8){const oldest=tickets.keys().next().value;if(oldest)tickets.delete(oldest);}
        tickets.set(catalogId,{catalog,expiresAt,deadline:performance.now()+60_000});
        return {catalogId,expiresAt,agentLabel:label,...catalog};
      }finally{busy=false;}
    },
    bind(who:Principal,messageId:string,input:Choice){
      prune();
      const ticket=tickets.get(input.catalogId);
      if(!allowed(who)||!ticket)return;
      const {model,effort}=input,{catalog}=ticket;
      if(!catalog.models.some(x=>same(x,model))||effort&&(!same(model,catalog.effortModel)||
        !catalog.efforts.some(x=>same(x,effort))))return;
      const choice=AcpSelectionV1.safeParse({v:1,configurationRevision:revision,model,...(effort?{effort}:{})});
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
