import {createHash} from 'node:crypto';
import {matchesHandoffLaunch,type HandoffAccess,type HandoffScope} from '@rundo/core';
import type {Principal,RemoteStatus} from '@rundo/protocol';
import type {ExecutionRepository,HandoffLaunchInput,LocalAcpExitRecord,ObserveHandoffLaunch} from '@rundo/db';
import {AcpLocalAgentDriver,type Authorization,type LocalAgent,type WorkspaceGrant} from '@rundo/agent-drivers/node';
import type {ManualHandoffRegistration} from '../session/manual-handoff.ts';
import {ExecutionWorker} from './execution-worker.ts';

type Result<T>=T|Promise<T>;
type Terminal=Exclude<RemoteStatus,{state:'running'}>;
type Store=ExecutionRepository&Readonly<{
  consumeFallbackPrompt?(who:Principal,id:string,claimId:string):boolean;
  expireHandoffApprovals(who:Principal,driverId:string):Result<number>;
  dueHandoffStarts(who:Principal,driverId:string,after:string,limit:number):Result<string[]>;
  handoffLaunchInput(who:Principal,id:string):Result<HandoffLaunchInput|undefined>;
  beginHandoff(who:Principal,id:string,observe:ObserveHandoffLaunch):Result<string|void>;
  authorizeHandoffLaunch(who:Principal,id:string,claimId:string,observe:ObserveHandoffLaunch):Result<boolean>;
  attachHandoff(who:Principal,id:string,claimId:string,externalId:string):Result<boolean>;
  appendOutput(who:Principal,id:string,externalId:string,messageId:string,text:string):Result<boolean>;
  recordAcpRetirement(who:Principal,receipt:LocalAcpExitRecord):Result<boolean>;
}>;
export type EnrolledHandoffTarget=Readonly<{
  agent:LocalAgent;grant:WorkspaceGrant;driverId:string;agentId:string;revision:string;
  /** Trusted host observation of actual process restrictions, not a CLI label or ACP capability. */
  enforcedAccess:HandoffAccess;
  current:Authorization;
}>;
export type LookupHandoffTarget=(scope:Readonly<HandoffScope>,agentId:string)=>EnrolledHandoffTarget|undefined;
export type HandoffRuntimeRegistration=Readonly<{driverId:string;lookupTarget:LookupHandoffTarget;dispatchApproved?:boolean;manual?:ManualHandoffRegistration}>;
export function validHandoffRuntimeRegistration(registration:HandoffRuntimeRegistration|undefined,ordinaryDriverId:string){
  return !registration||registration.driverId!==ordinaryDriverId&&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(registration.driverId)&&typeof registration.lookupTarget==='function'&&
    (registration.dispatchApproved===undefined||typeof registration.dispatchApproved==='boolean');
}
type Attempt={
  owner:Principal;input:HandoffLaunchInput;target:EnrolledHandoffTarget;
  claimId:string;observe:ObserveHandoffLaunch;writes:Promise<void>;writeFailed:boolean;admitted:boolean;
  attachment:Promise<string|undefined>;handle?:string;
};
const revision=/^[a-f0-9]{64}$/;
const terminal=['succeeded','failed','cancelled'];
const denied=()=>Error('接班执行未确认');
const ownerKey=(who:Principal,id:string)=>JSON.stringify([who.tenant,who.actor,id]);

/** Only explicitly enrolled execution hosts supply lookupTarget. No public route or normal queue
 * can construct a target or promote an ACP permission label into a trusted execution grant. */
export function createHandoffAcpWorker(store:Store,driverId:string,lookupTarget:LookupHandoffTarget,
  recordFinal:(who:Principal,id:string,externalId:string,status:Terminal)=>Result<boolean>,
  clock:()=>number=Date.now,mayStart?:(who:Principal,id:string)=>Promise<boolean>){
  let closed=false;
  let starting:Promise<'not-started'|'attached'|'unconfirmed'>|undefined;
  const attempts=new Map<string,Attempt>();
  let after='';
  // Only the process with the private claim receives a driver binding and can consume the final grant.
  const driver=new AcpLocalAgentDriver({
    async resolve(run,actor){
      if(!actor)return;
      const found=attempts.get(ownerKey(actor,run.runId));
      if(!found||run.prompt!==found.input.instruction||run.idempotencyKey!==run.runId+':start'||!found.observe())return;
      const {target,input,claimId,observe}=found;
      const {pin}=input;
      return {agent:target.agent,grant:target.grant,...(input.exactFallback?{
        consumeFirstPrompt:()=>!!observe()&&store.consumeFallbackPrompt?.(actor,run.runId,claimId)===true,
      }:{handoffContext:input.context}),
        authorize:admission=>admission.owner===actor.actor&&admission.workspace===pin.scope.workspace&&
          admission.taskId===run.runId&&admission.key===run.idempotencyKey&&admission.digest===pin.instructionDigest&&!!observe(),
        async commitLaunch(signal){
          if(signal.aborted||!observe()||(mayStart&&!await mayStart(actor,run.runId)))return false;
          found.admitted=await store.authorizeHandoffLaunch(actor,run.runId,claimId,()=>{
            return signal.aborted?undefined:observe();
          });
          return found.admitted&&(!mayStart||await mayStart(actor,run.runId))&&
            !signal.aborted&&clock()<pin.expiresAt&&!!observe();
        }};
    },
    text(event){
      // The driver only emits assistant output after insertion; the ledger attributes it by handle.
      const entry=[...attempts.values()].find(item=>item.input.pin.taskId===event.runId);
      if(!entry?.admitted)return;
      entry.writes=entry.writes.then(async()=>{
        if(!await store.appendOutput(entry.owner,event.runId,event.externalId,event.messageId,event.text))throw denied();
      }).catch(()=>{entry.writeFailed=true;});
    },
    async reconcileResult(_run,outcome){
      if(outcome.stopReason==='cancelled')return {state:'cancelled'};
      if(!outcome.evidence?.backgroundClear)return;
      if(outcome.stopReason==='end_turn'&&outcome.evidence.assistantTextSeen)
        return {state:'succeeded',summary:'接班 Agent 已确认回复完成且无后台活动。'};
      if(['error','refusal','max_tokens','max_turn_requests'].includes(outcome.stopReason))
        return {state:'failed',summary:'接班 Agent 确认未完成此轮。'};
    },
    async finalReceipt(run,externalId,status,actor){
      const entry=actor&&attempts.get(ownerKey(actor,run.runId));
      if(!entry?.admitted||await entry.attachment!==externalId)throw denied();
      await entry.writes;
      if(entry.writeFailed||!await recordFinal(entry.owner,run.runId,externalId,status))throw denied();
    },
    async retirementReceipt(receipt,actor){
      const entry=actor&&attempts.get(ownerKey(actor,receipt.runId));
      if(!entry?.admitted||await entry.attachment!==receipt.externalId||
        !await store.recordAcpRetirement(entry.owner,{...receipt,sourceConfigurationRevision:entry.target.revision}))throw denied();
    },
  });
  const monitor=new ExecutionWorker(store,driver,driverId);
  async function start(who:Principal,id:string){
    // Reserve local handshake capacity before asking storage for an irreversible claim.
    if(closed||starting||!driver.acceptsNewRun)return 'not-started' as const;
    starting=run(who,id);
    try{return await starting;}finally{starting=undefined;}
  }
  async function run(who:Principal,id:string){
    const owner=Object.freeze({tenant:who.tenant,actor:who.actor});
    const input=await store.handoffLaunchInput(owner,id);
    if(!input||closed||!driver.acceptsNewRun||input.pin.targetDriverId!==driverId||mayStart&&!await mayStart(owner,id))
      return 'not-started' as const;
    const {pin}=input;
    const registered=lookupTarget(pin.scope,pin.targetAgentId);
    if(!registered||!revision.test(registered.revision)||registered.grant.root!==registered.agent.cwd||
      registered.grant.owner!==owner.actor||registered.grant.workspace!==pin.scope.workspace)return 'not-started' as const;
    const target=Object.freeze({...registered,agent:Object.freeze({...registered.agent,args:Object.freeze([...registered.agent.args]),
      searchPath:registered.agent.searchPath&&Object.freeze([...registered.agent.searchPath])}),grant:Object.freeze({...registered.grant})});
    const seal=(item:EnrolledHandoffTarget)=>JSON.stringify([item.agent,item.grant,item.driverId,item.agentId,item.revision,item.enforcedAccess]);
    const snapshot=seal(registered),key=id+':start';
    const admission=Object.freeze({owner:owner.actor,workspace:pin.scope.workspace,taskId:id,key,
      digest:createHash('sha256').update(input.instruction).digest('hex')});
    const observe:ObserveHandoffLaunch=()=>{
      if(closed||lookupTarget(pin.scope,pin.targetAgentId)!==registered||seal(registered)!==snapshot||
        registered.current!==target.current||!target.current(admission))return;
      return {scope:pin.scope,taskId:id,idempotencyKey:key,planDigest:pin.planDigest,driverId:target.driverId,agentId:target.agentId,
        configurationRevision:target.revision,enforcedAccess:target.enforcedAccess,approvalId:pin.approvalId,actionDigest:pin.actionDigest,
        instructionDigest:admission.digest};
    };
    const observation=observe();
    if(!observation||!matchesHandoffLaunch(pin,observation,clock()))return 'not-started' as const;
    const claimId=await store.beginHandoff(owner,id,observe);
    if(!claimId)return 'not-started' as const;
    const mapKey=ownerKey(owner,id),attachment=Promise.withResolvers<string|undefined>();
    const attempt:Attempt={owner,input,target,claimId,observe,attachment:attachment.promise,
      writes:Promise.resolve(),writeFailed:false,admitted:false};
    attempts.set(mapKey,attempt);
    let attached=false;
    try{
      // A claim is never retried, including after an exception or a lost insertion acknowledgement.
      const {externalId}=await driver.start({runId:id,idempotencyKey:key,prompt:input.instruction},owner);
      try{attached=await store.attachHandoff(owner,id,claimId,externalId);}catch{/* Read exact receipt below; do not replay startup. */}
      if(!attached)attached=(await store.get(owner,id))?.externalId===externalId;
      if(attached)attempt.handle=externalId;
      return attached?'attached' as const:'unconfirmed' as const;
    }catch{return 'unconfirmed' as const;}
    finally{attachment.resolve(attempt.handle);if(!attached)attempts.delete(mapKey);}
  }
  async function poll(owner:Principal){
    if(closed)return;
    await store.expireHandoffApprovals(owner,driverId);
    for(const [key,entry] of attempts){
      if(closed)break;
      if(!entry.handle)continue;
      const task=await store.get(entry.owner,entry.input.pin.taskId);
      if(!task||terminal.includes(task.state)){
        // The driver may still be persisting the independent ACP exit witness after the terminal result.
        if(!driver.localHandles().includes(entry.handle))attempts.delete(key);
        continue;
      }
      if(task.externalId===entry.handle)await monitor.tick(entry.owner,task.id);
    }
  }
  async function dispatch(owner:Principal){
    if(closed||starting||!driver.acceptsNewRun)return;
    const candidates=await store.dueHandoffStarts(owner,driverId,after,8);
    if(!candidates.length){after='';return;}
    for(const id of candidates){
      if(closed||starting||!driver.acceptsNewRun)return;
      after=id;
      if(await start(owner,id)!=='not-started')break;
    }
  }
  async function close(){
    closed=true;
    await driver.close();
    await starting?.catch(()=>undefined);
    attempts.clear();
  }
  return Object.freeze({start,poll,dispatch,close});
}
