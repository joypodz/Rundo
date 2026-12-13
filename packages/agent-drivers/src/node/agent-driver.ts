import {randomUUID} from 'node:crypto';
import {maxLocalRuns,type CommandCheck} from '@rundo/core';
import {RemoteStatus,type AcpLivePhase,type AcpPreparation} from '@rundo/protocol/execution';
import type {Principal} from '@rundo/protocol';
import type {Driver,DriverCapabilities,StartRequest} from '../index.ts';
import {runApprovedAcpTurn,type AcpContextUsage,type AcpSelectedPrompt,type AcpHandoffContext,type AcpExitEvidence,type AcpToolActivity,type Authorization,type AcpSessionMcpBinding,type LiveFollowUpPort} from './acp-session.ts';
import {beginGitRollback} from './git-rollback.ts';
import type {LocalAgent} from './acp-stdio.ts';
import type {WorkspaceGrant} from './safety-fuse.ts';
import type {ReviewAcpReadPermission} from './read-permission.ts';

type ResolvedRun=Readonly<{agent:LocalAgent;grant:WorkspaceGrant;authorize:Authorization;sessionMcp?:AcpSessionMcpBinding;
  // Private execution bindings only. A queue claim or client label never supplies this grant.
  consumeFirstPrompt?:()=>boolean|Promise<boolean>;recordRefusal?:(step:AcpPreparation)=>boolean|Promise<boolean>;recordLoginRequired?:()=>Promise<boolean>;selected?:AcpSelectedPrompt;commitLaunch?:(signal:AbortSignal)=>Promise<boolean>;handoffContext?:AcpHandoffContext}>;
type FinalResult=Exclude<RemoteStatus,{state:'running'}>;
type TerminalEvidence=Awaited<ReturnType<typeof runApprovedAcpTurn>>;
export type AcpRetirementReceipt=Readonly<AcpExitEvidence & {
  receiptId:string;runId:string;externalId:string;owner:string;workspace:string;
}>;
type Hooks=Readonly<{
  reserved?(run:Readonly<StartRequest>,principal?:Readonly<Principal>):void;
  exclusiveWorkspaceReady?():boolean;
  // A refused result means a trusted repository already committed the exact unsent attempt.
  resolve(request:Readonly<StartRequest>,principal?:Readonly<Principal>):Promise<ResolvedRun|Readonly<{refused:true}>|undefined>;
  followups?(run:Readonly<StartRequest>,externalId:string,principal?:Readonly<Principal>,maximum?:number):LiveFollowUpPort|undefined;
  reviewReadPermission?:ReviewAcpReadPermission;
  reviewCommand?:(check:CommandCheck,signal:AbortSignal)=>Promise<boolean>;
  truncated?(event:Readonly<{runId:string;externalId:string}>):void;
  text(event:Readonly<{runId:string;externalId:string;messageId:string;text:string}>):void;
  tool?(event:AcpToolActivity & Readonly<{runId:string;externalId:string}>):void;
  usage?(event:AcpContextUsage & Readonly<{runId:string;externalId:string}>):void;
  // Foreground idle is not a task result. A separate durable policy must confirm it.
  reconcileResult?(run:Readonly<StartRequest>,evidence:TerminalEvidence,principal?:Readonly<Principal>):Promise<FinalResult|undefined>;
  // Only configured POSIX ACP runs collect this optional witness. Not inferred from idle.
  retirementReceipt?(receipt:AcpRetirementReceipt,principal?:Readonly<Principal>):void|Promise<void>;
  // Providing this hook declares a durable receipt and a launch grant that rejects terminal task IDs.
  finalReceipt?(run:Readonly<StartRequest>,externalId:string,status:FinalResult,principal?:Readonly<Principal>):void|Promise<void>;
}>;
type Entry={request:Readonly<StartRequest>;principal?:Readonly<Principal>;id:string;controller:AbortController;
  receipt:Promise<{externalId:string}>;observed:boolean;result?:FinalResult;ambiguous:boolean;
  step?:AcpPreparation|'sending';
  progress?:'awaiting-output'|'retrying'|'unconfirmed';
  preview?:(after:number)=>string|undefined;
  cancelForeground?:()=>Promise<void>;cancelDelivery?:Promise<void>};
const denied=()=>Error('ACP 执行尚未确认；不自动重试');
const maxUnresolved=256,maxRecentlyConfirmed=32;
const valid=(key:string)=>typeof key==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(key);
async function within<T>(signal:AbortSignal,op:(signal:AbortSignal)=>Promise<T>){
  const bound=AbortSignal.any([signal,AbortSignal.timeout(3000)]);
  bound.throwIfAborted();
  let reject:()=>void=()=>{};
  const stopped=new Promise<never>((_resolve,fail)=>{
    reject=()=>fail(denied());
    bound.addEventListener('abort',reject,{once:true});
  });
  try{return await Promise.race([stopped,op(bound)]);}
  finally{bound.removeEventListener('abort',reject);}
}

export class AcpLocalAgentDriver implements Driver {
  readonly capabilities:DriverCapabilities=Object.freeze({protocolVersion:1,execution:'local',recoveryLookup:false,cancellation:true});
  #stopped=false;
  readonly #attempts=new Map<string,Entry>();
  readonly #handles=new Map<string,Entry>();
  readonly #confirmed=new Set<string>();
  readonly #running=new Set<Promise<void>>();
  readonly #hooks:Hooks;
  constructor(hooks:Hooks){this.#hooks=Object.freeze({...hooks});}

  get acceptsNewRun(){
    if(this.#stopped||this.#attempts.size-this.#confirmed.size>=maxUnresolved)return false;
    // Do not claim another queued task while a dedicated worktree has a writer or a stale lock.
    const ready=this.#hooks.exclusiveWorkspaceReady;
    return ready?this.#running.size===0&&ready():this.#running.size<maxLocalRuns;
  }

  /** A local preview can never serve as a start, a status or a delivery
   * receipt. Only the exact attached foreground writer can supply it. */
  preview(who:Principal,runId:string,externalId:string,after:number){
    const entry=this.#handles.get(externalId);
    if(this.#stopped||!entry?.observed||entry.ambiguous||entry.result||entry.controller.signal.aborted||
      entry.request.runId!==runId||entry.principal?.tenant!==who.tenant||entry.principal.actor!==who.actor)return;
    return entry.preview?.(after);
  }
  /** A resolver can fail before returning a refusal callback. Only the
   * worker holding the exact durable unspent receipt may retire it. */
  confirmedUnsent(who:Principal,runId:string){
    const key=runId+':start',entry=this.#attempts.get(key);
    if(entry?.ambiguous&&!entry.observed&&entry.principal?.tenant===who.tenant&&entry.principal.actor===who.actor)
      this.#retainConfirmed(key);
  }
  // Ephemeral, owner-scoped progress. This cannot act as an insertion ID,
  // a final result, a launch grant or a reason to replay an uncertain call.
  phase(who:Principal,runId:string,externalId:string|null):AcpLivePhase|undefined{
    const entry=this.#attempts.get(runId+':start');
    if(this.#stopped||!entry||entry.result||entry.request.runId!==runId||
      entry.principal?.tenant!==who.tenant||entry.principal.actor!==who.actor||
      externalId!==null&&entry.id!==externalId)return;
    if(entry.ambiguous)return 'unconfirmed';
    if(!entry.observed)return entry.step??'connection';
    return entry.progress;
  }
  localHandles(){
    return this.#stopped?[]:[...this.#handles].filter(([,entry])=>
      !entry.ambiguous&&!this.#confirmed.has(entry.request.idempotencyKey)).map(([id])=>id);
  }

  #retainConfirmed(key:string){
    // The ledger now owns replay fencing and result recovery. A small tail still answers recent duplicate observations.
    this.#confirmed.add(key);
    if(this.#confirmed.size<=maxRecentlyConfirmed)return;
    const oldest=this.#confirmed.values().next().value;
    if(oldest===undefined)return;
    const entry=this.#attempts.get(oldest);
    this.#confirmed.delete(oldest);this.#attempts.delete(oldest);
    if(entry)this.#handles.delete(entry.id);
  }

  async start(request:StartRequest,principal?:Principal){
    if(this.#stopped||!valid(request.runId)||request.idempotencyKey!==request.runId+':start'||
      typeof request.prompt!=='string'||!request.prompt.trim()||Buffer.byteLength(request.prompt)>12_000)throw denied();
    const prior=this.#attempts.get(request.idempotencyKey);
    if(prior){
      if(prior.request.runId!==request.runId||prior.request.prompt!==request.prompt||prior.ambiguous||
        prior.principal?.tenant!==principal?.tenant||prior.principal?.actor!==principal?.actor)throw denied();
      return prior.receipt;
    }
    if(!this.acceptsNewRun)throw denied();
    const id=randomUUID(),controller=new AbortController();
    const start=Promise.withResolvers<{externalId:string}>();
    const entry:Entry={request:Object.freeze({...request}),principal:principal?Object.freeze({...principal}):undefined,
      id,controller,receipt:start.promise,observed:false,ambiguous:false};
    this.#attempts.set(request.idempotencyKey,entry);
    const work=(async()=>{
      let sessionMcp:AcpSessionMcpBinding|undefined;
      let recordRefusal:ResolvedRun['recordRefusal'];
      let loginRefused=false,recordLoginRequired:ResolvedRun['recordLoginRequired'];
      try{
        const binding=await within(controller.signal,()=>this.#hooks.resolve(entry.request,entry.principal));
        if(binding&&'refused' in binding){
          this.#retainConfirmed(entry.request.idempotencyKey);
          throw denied();
        }
        sessionMcp=binding?.sessionMcp;
        if(!binding||controller.signal.aborted)throw denied();
        const commitLaunch=binding.commitLaunch;
        recordLoginRequired=binding.recordLoginRequired;
        recordRefusal=binding.recordRefusal;
        let rollback:ReturnType<typeof beginGitRollback>|undefined;
        // No automatic rollback. Only a turn with confirmed background completion yields a sealed preview.
        const outcome=await runApprovedAcpTurn(binding.agent,binding.grant,
          {taskId:entry.request.runId,key:entry.request.idempotencyKey,prompt:entry.request.prompt,selected:binding.selected,consumeFirstPrompt:binding.consumeFirstPrompt,
            reviewCommand:entry.principal&&this.#hooks.reviewCommand?(operation,signal)=>
              this.#hooks.reviewCommand!(Object.freeze({...entry.principal!,taskId:entry.request.runId,externalId:id,
                workspace:binding.grant.workspace,...operation}),signal):undefined,
            onTruncation:this.#hooks.truncated?()=>this.#hooks.truncated!({runId:entry.request.runId,externalId:id}):undefined,
            onPreview:read=>{entry.preview=read;},
            onPreparation:step=>{entry.step=step;},onSending:()=>{entry.step='sending';},
            onProgress:phase=>{entry.progress=phase;},
            onAdmissionLoginRequired:()=>{loginRefused=true;},...(binding.handoffContext?{handoffContext:binding.handoffContext}:{})},binding.authorize,
          event=>this.#hooks.text({...event,runId:entry.request.runId,externalId:id}),controller.signal,()=>{
            controller.signal.throwIfAborted();
            entry.observed=true;this.#handles.set(id,entry);start.resolve({externalId:id});
          }, cancel=>{entry.cancelForeground=cancel;},this.#hooks.reviewReadPermission,sessionMcp?.descriptor,this.#hooks.followups?.(entry.request,id,entry.principal,binding.agent.maxFollowupTurns),
          event=>this.#hooks.usage?.({...event,runId:entry.request.runId,externalId:id}),
          event=>this.#hooks.tool?.({...event,runId:entry.request.runId,externalId:id}),
          binding.agent.gitRollback==='exclusive-worktree'?()=>{
            rollback=beginGitRollback(entry.request.runId,binding.grant.root);
          }:undefined,Boolean(this.#hooks.retirementReceipt),
          commitLaunch?signal=>within(signal,commitLaunch):undefined);
        const reconcile=this.#hooks.reconcileResult;
        const final=RemoteStatus.safeParse(reconcile?await within(controller.signal,()=>reconcile(entry.request,outcome,entry.principal)):undefined);
        if(final.success&&final.data.state!=='running'&&(final.data.state!=='cancelled'||
          (entry.cancelDelivery!==undefined&&outcome.stopReason==='cancelled'))){
          if(final.data.state==='cancelled')await entry.cancelDelivery;
          // Publish only after terminal evidence and any requested cancellation have been confirmed.
          await this.#hooks.finalReceipt?.(entry.request,id,final.data,entry.principal);
          if(rollback&&outcome.evidence?.backgroundClear){
            // Unsupported changes must not turn a verified execution result into an ambiguous one.
            try{rollback.finish();}catch{/* Unsealed snapshots fail closed at preview. */}
          }
          if(this.#hooks.retirementReceipt&&this.#hooks.finalReceipt&&'exit' in outcome&&outcome.exit&&
            !controller.signal.aborted){
            const {issue,...exit}=outcome.exit;
            const receipt=Object.freeze({...exit,...(final.data.state==='failed'&&issue?{issue}:{}),receiptId:randomUUID(),runId:entry.request.runId,
              externalId:id,owner:binding.grant.owner,workspace:binding.grant.workspace});
            // Failed receipt persistence must not be converted to a positive handoff witness.
            try{await within(controller.signal,async()=>this.#hooks.retirementReceipt?.(receipt,entry.principal));}catch{/* No retry. */}
          }
          entry.result=final.data;
          if(this.#hooks.finalReceipt)this.#retainConfirmed(entry.request.idempotencyKey);
        }
        else entry.ambiguous=true;
      }catch{
        entry.ambiguous=true;
        // No external handle, assistant result or retirement proof: authentication refusal
        // is observed before the first prompt. Only an owner-scoped durable write frees capacity.
        if(loginRefused&&!entry.observed&&!controller.signal.aborted&&recordLoginRequired){
          try{if(await within(controller.signal,recordLoginRequired))this.#retainConfirmed(entry.request.idempotencyKey);}
          catch{/* Preserve ambiguity when the ledger could not record the refusal. */}
        }
        if(!entry.observed&&recordRefusal&&!this.#confirmed.has(entry.request.idempotencyKey)){
          try{if(await recordRefusal(!entry.step||entry.step==='sending'?'connection':entry.step))this.#retainConfirmed(entry.request.idempotencyKey);}
          catch{/* Keep ambiguous attempts parked if a durable refusal cannot be recorded. */}
        }
        start.reject(denied());
      }finally{entry.preview=undefined;sessionMcp?.close();}
    })();
    this.#running.add(work);
    void work.then(()=>this.#running.delete(work),()=>this.#running.delete(work));
    // The next caller can now recheck real capacity. Never signal before this reservation.
    try{this.#hooks.reserved?.(entry.request,entry.principal);}catch{/* A signal cannot change the receipt. */}
    return entry.receipt;
  }

  async getStatus(externalId:string):Promise<RemoteStatus>{
    const entry=this.#handles.get(externalId);
    if(this.#stopped||!entry?.observed||entry.ambiguous)throw denied();
    return entry.result??{state:'running'};
  }

  async requestCancel(externalId:string,key:string){
    const entry=this.#handles.get(externalId);
    if(this.#stopped||!entry?.observed||entry.ambiguous||key!==entry.request.runId+':cancel')throw denied();
    if(entry.cancelDelivery)return entry.cancelDelivery;
    const cancel=entry.cancelForeground;
    if(entry.result||!cancel)throw denied();
    // One emission for this turn; no retry on ambiguous transport errors.
    entry.cancelDelivery=within(entry.controller.signal,cancel).catch(()=>{
      entry.ambiguous=true;
      throw denied();
    });
    return entry.cancelDelivery;
  }

  async close(){
    this.#stopped=true;
    for(const entry of this.#attempts.values())entry.controller.abort();
    await Promise.allSettled([...this.#running]);
    this.#handles.clear();this.#attempts.clear();this.#confirmed.clear();
  }
}
