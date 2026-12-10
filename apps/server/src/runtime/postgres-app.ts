import {pgReviewSetup} from '../gateway/postgres-im-review.ts';
import type {Task} from '@rundo/db';
import {webAcpRetry} from '../gateway/acp-retry.ts';
import {webAcpCatalog,type AcpOptionSource} from '../gateway/acp-options.ts';
import {pgFeishuFollowupReviews} from '@rundo/db/feishu-followup-reviews';
import {sendFeishuRollbackLink} from '../gateway/feishu-rollback.ts';
import {canStartLocalExecution,type LocalExecutionAvailable} from './execution-availability.ts';
import type {Driver} from '@rundo/agent-drivers';
import {createHostedPluginWorker} from './hosted-plugin-worker.ts';
import type {RundoPluginRegistry} from '@rundo/sdk';
import {createHash,timingSafeEqual} from 'node:crypto';
import {Hono} from 'hono';
import type {Inbound,Principal} from '@rundo/protocol';
import {PostgresRuntimeArtifacts} from '@rundo/db/postgres-runtime-artifacts';
import type {RuntimeReadArtifact} from './artifact-reader.ts';
import {PostgresRuntimeRepository,type RuntimePostgres} from '@rundo/db/postgres-runtime';
import {createManualHandoff} from '../session/manual-handoff.ts';
import {createHandoffAcpWorker,validHandoffRuntimeRegistration,type HandoffRuntimeRegistration} from './handoff-acp-worker.ts';
import {createLocalAcpWorker} from './local-acp-worker.ts';
import {makeRuntimeTaskRoutes,type AgentReadinessProbe,type LocalRollback} from '../gateway/task-routes.ts';
import {pgStatusDelivery} from '@rundo/db/runtime-status-delivery';
import {postgresIntakeReceipts} from '@rundo/db/runtime-intake-receipts';
import {intakeNotice,intakeReceiptPump} from '../gateway/intake-receipts.ts';
import {postgresOperatorControls,OperatorChannel} from './operator-controls.ts';
import {channelStatusSender} from '../gateway/channel-status.ts';
import {acceptedRuntimeSource,feishuFollowupBinding,runtimeChannelIntake,type ThreadCommand,type RuntimeChannelRegistration} from '../gateway/channel-intake.ts';
import {createRuntimeReadApprovals} from '../security/read-approvals.ts';
import {PostgresTunnelStore} from '@rundo/db/postgres-tunnel-store';
import {makeStoredTunnelRoutes} from '../gateway/tunnel-routes.ts';
import {deviceOwnerRoutes} from '../gateway/device-owner.ts';
import {devicePairingRoutes} from '../gateway/device-pairing.ts';
import {mountRuntimeAssets} from '../gateway/assets-routes.ts';

type Hooks=Parameters<typeof createLocalAcpWorker>[2];
const prefix='Bearer rundo-owner-';
const secret=/^[a-f0-9]{64}$/;
const digest=(value:string)=>createHash('sha256').update(value).digest();

/** Optional PostgreSQL runtime, without preview or Redis dependencies. */
export function createPostgresRuntimeApp(options:Readonly<{
  store:RuntimePostgres;imAssociationGeneration?:number;owner:Principal;ownerToken:string;acpOptionSource?:AcpOptionSource;agentReadiness?:AgentReadinessProbe;handoffTarget?:HandoffRuntimeRegistration;handoffSource?:Readonly<{workspace:string;configurationRevision:string}>;rollback?:LocalRollback;localExecutionAvailable?:LocalExecutionAvailable;onCommittedWork?:()=>void;plugins?:RundoPluginRegistry;driverId:string;memoryWorkspace?:string;enableReadReview?:boolean;enableTunnel?:boolean;slack?:RuntimeChannelRegistration['slack'];feishu?:RuntimeChannelRegistration['feishu'];telegram?:RuntimeChannelRegistration['telegram'];readArtifact?:RuntimeReadArtifact;clock?:()=>number;
}> & ({hooks:Hooks;hostedPlugin?:never}|{hostedPlugin:Readonly<{name:string;driver:Driver;acceptsNewRun?:()=>boolean}>;hooks?:never})){
  const {ownerToken,driverId,clock}=options;
  if(options.feishu?.reviewedTurnWorkspace||!secret.test(ownerToken)||!options.owner.tenant||!options.owner.actor||
    !validHandoffRuntimeRegistration(options.handoffTarget,driverId)||options.handoffTarget?.manual?.authorizeRateLimitFallback||
    (options.hostedPlugin&&(options.imAssociationGeneration!==undefined||options.handoffTarget||options.handoffSource||options.rollback||options.agentReadiness||options.localExecutionAvailable||options.memoryWorkspace||options.enableReadReview||options.enableTunnel||options.readArtifact||options.slack||options.feishu||options.telegram)))throw Error('运行端授权配置无效');
  if(options.memoryWorkspace&&!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(options.memoryWorkspace))
    throw Error('记忆工作区配置无效');
  const handoffSource=options.handoffSource?Object.freeze({...options.handoffSource}):undefined;
  if(handoffSource&&(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(handoffSource.workspace)||
    !/^[a-f0-9]{64}$/.test(handoffSource.configurationRevision)||
    options.memoryWorkspace&&options.memoryWorkspace!==handoffSource.workspace))
    throw Error('ACP 退出证据工作区无效');
  const owner=Object.freeze({...options.owner}),expected=digest(ownerToken);
  const ledger=new PostgresRuntimeRepository(options.store,clock,options.onCommittedWork),app=new Hono();
  let ending=false,writeFailed=false;
  let writes=Promise.resolve();
  app.onError((_error,c)=>c.json({error:'Rundo 运行端暂不可用'},503));
  app.use('*',async(c,next)=>{
    if(ending||writeFailed)return c.json({error:'Rundo 运行端暂不可用'},503);
    return next();
  });
  app.get('/healthz',c=>c.json({ok:true}));
  mountRuntimeAssets(app);
  const readApprovals=options.enableReadReview===true?createRuntimeReadApprovals(owner.actor,clock):undefined;
  const artifacts=options.readArtifact?{store:new PostgresRuntimeArtifacts(options.store),read:options.readArtifact}:undefined;
  const acpCatalog=webAcpCatalog(options.acpOptionSource,owner,options.hooks?.selectedEnrollment,driverId,clock);
  const controls=options.hostedPlugin?undefined:postgresOperatorControls(options.store);
  const receiptStore=postgresIntakeReceipts(options.store);
  const sender=channelStatusSender(options),statusDelivery=sender?{sender,store:pgStatusDelivery(options.store),cards:receiptStore.liveCards}:undefined;
  const reviewBinding=feishuFollowupBinding(options.feishu,driverId,sender?.liveBinding);
  const feishuFollowupReviews=reviewBinding?pgFeishuFollowupReviews(options.store,reviewBinding):undefined;
  const shared=options.imAssociationGeneration===undefined?undefined:pgReviewSetup(options.store,{
    ...options,source:options.hooks?.selectedEnrollment??handoffSource});
  const imAssociation=shared?.registration.attach(options.imAssociationGeneration!);
  const receiveIm=async(who:Principal,event:Inbound,command?:ThreadCommand,signedRoot=false)=>{
    const provider=OperatorChannel.safeParse(event.channel);
    if(provider.success&&(await controls?.read(who))?.pausedChannels.includes(provider.data))return;
    if(command?.kind==='followup')
      return feishuFollowupReviews?.offer(who,command.target,event.thread,event.messageId,command.messageId,command.text);
    if(command?.kind==='stop')return ledger.flagCancel(who,command.id,{installation:event.installation,thread:event.thread});
    if(command?.kind==='rollback'){
      if(options.rollback&&statusDelivery)await sendFeishuRollbackLink({who,event,driverId,
        task:await ledger.get(who,command.id),...statusDelivery});
      return;
    }
    // This shared ledger has no cluster-wide node directory. Don't infer no executor from this host.
    return ledger.receive(who,event,driverId,900_000,{workspace:shared?.workspace??handoffSource?.workspace??'default',mode:'direct',
      recordSignedRoot:signedRoot?imAssociation?.recordFreshSignedRoot:undefined,
      feishuRegistration:event.channel==='feishu'?reviewBinding?.registration:undefined,
      intakeNotice:intakeNotice(sender,undefined,who,event.channel)});
  };
  const intake=runtimeChannelIntake(options,owner,receiveIm,statusDelivery?{ledger,store:statusDelivery.store,clock}:undefined,
    undefined,imAssociation?(who,event)=>receiveIm(who,event,undefined,true):undefined);
  app.route('/',intake.app);
  const notices=intakeReceiptPump(sender,receiptStore,owner,intake.sources,async()=>
    (await controls?.read(owner))?.pausedChannels,clock);
  const memories=options.memoryWorkspace?{workspace:options.memoryWorkspace,store:ledger}:undefined;
  const tunnel=options.enableTunnel?new PostgresTunnelStore(options.store,clock):undefined;
  async function authenticate(request:Request){
    const header=request.headers.get('authorization')??'';
    const token=header.startsWith(prefix)?header.slice(prefix.length):'';
    return secret.test(token)&&timingSafeEqual(expected,digest(token))?owner:undefined;
  }
  const backend=options.hostedPlugin?
    createHostedPluginWorker(ledger,driverId,owner,options.hostedPlugin.driver,options.hostedPlugin.acceptsNewRun):localWorker(options.hooks);
  const liveSource=handoffSource&&'localHandles' in backend?{...handoffSource,
    ownsHandle:(id:string)=>backend.localHandles().includes(id)}:undefined;
  const manualHandoff=options.handoffTarget?createManualHandoff(ledger,options.handoffTarget,driverId,clock,
    artifacts?async(who,id)=>artifacts.store.list(who,id):undefined,liveSource):undefined;
  const sourceRevision=handoffSource?.configurationRevision;
  const queueHandoffReviews=async()=>{
    if(!handoffSource||!manualHandoff)return;
    const admit=async(task:Task)=>!(ending||writeFailed)&&task.channel==='web'&&acceptedRuntimeSource(task,intake.sources)&&
        !(await controls?.read(owner))?.pauseStarts;
    await manualHandoff.proposeRateLimitHandoffs(owner,handoffSource.configurationRevision,admit);
    await manualHandoff.proposeRepeatedFailureHandoffs(owner,handoffSource,admit);
  };
  const primaryCoolingDown=()=>sourceRevision&&manualHandoff?manualHandoff.coolingDown(owner,sourceRevision):false;
  app.route('/',makeRuntimeTaskRoutes({imAssociation,acpCatalog,acpRetry:webAcpRetry(ledger,owner,options.acpOptionSource,options.hooks?.selectedEnrollment,handoffSource,clock),acpReview:(who,id)=>ledger.acpSelectionForReview(who,id),feishuFollowupReviews,manualHandoff,handoff:options.handoffTarget?{driverId:options.handoffTarget.driverId,store:ledger}:undefined,agentReadiness:options.agentReadiness,executionWorkspace:handoffSource?.workspace,rollback:options.rollback,localExecutionAvailable:options.localExecutionAvailable,driverId,clock,controls,ledger,memories,externalSources:intake.sources,plugins:options.plugins,hostedPlugin:options.hostedPlugin?.name,statusDelivery,artifacts,readApprovals,preferences:ledger,timeline:ledger,deviceTunnel:Boolean(tunnel),authenticate}));
  if(tunnel){
    app.route('/',makeStoredTunnelRoutes(tunnel,250));
    app.route('/',deviceOwnerRoutes(tunnel,ledger,authenticate));
    app.route('/',devicePairingRoutes(tunnel,authenticate,clock));
  }
  const {worker,acceptsNewRun,close:closeWorker}=backend;
  const dispatchApprovedHandoffs=options.handoffTarget?.dispatchApproved===true;
  const handoff=options.handoffTarget?createHandoffAcpWorker(ledger,options.handoffTarget.driverId,
    options.handoffTarget.lookupTarget,(who,id,externalId,status)=>ledger.recordLocalFinal(who,id,externalId,status),clock,async(who,id)=>{
      const task=await ledger.get(who,id);
      return !ending&&!writeFailed&&!!task&&acceptedRuntimeSource(task,intake.sources)&&!(await controls?.read(who))?.pauseStarts;
    }):undefined;
  const startHandoff=(id:string)=>handoff?.start(owner,id)??Promise.resolve('not-started' as const);
  function localWorker(hooks:Hooks):ReturnType<typeof createLocalAcpWorker>{return createLocalAcpWorker(ledger,driverId,{
    selectedEnrollment:hooks.selectedEnrollment,
    mayStartSelected:async(who):Promise<boolean>=>!ending&&!writeFailed&&who.tenant===owner.tenant&&who.actor===owner.actor&&
      canStartLocalExecution(options.localExecutionAvailable,who)&&!await primaryCoolingDown()&&!(await controls?.read(who))?.pauseStarts,
    async bind(who,task){
      if(!acceptedRuntimeSource(task,intake.sources))return undefined;
      return hooks.bind(who,task);
    },
    exclusiveWorkspaceReady:hooks.exclusiveWorkspaceReady,
    reconcileResult:hooks.reconcileResult,reviewReadPermission:readApprovals?.review,
    onTool(event){
      writes=writes.then(async()=>{
        if(!writeFailed&&await ledger.recordTool(owner,event.runId,event.externalId,event))hooks.onTool?.(event);
      }).catch(()=>{writeFailed=true;});
    },
    onUsage(event){
      writes=writes.then(async()=>{
        if(!writeFailed&&await ledger.recordUsage(owner,event.runId,event.externalId,event))hooks.onUsage?.(event);
      }).catch(()=>{writeFailed=true;});
    },
    onText(event){
      // Preserve arrival order and drain writes before polling for terminal state.
      writes=writes.then(async()=>{
        if(writeFailed)return;
        if(await ledger.appendOutput(owner,event.runId,event.externalId,event.messageId,event.text))hooks.onText(event);
      }).catch(()=>{writeFailed=true;});
    },
    retirementReceipt:handoffSource?async(receipt,actor)=>{
      if(!actor||receipt.workspace!==handoffSource.workspace||!await ledger.recordAcpRetirement(actor,{...receipt,sourceConfigurationRevision:handoffSource.configurationRevision}))
        throw Error('退出回执未确认');
    }:undefined,
    async finalReceipt(run,externalId,status,actor){
      // Commit after earlier output writes, independently of which server next reads the task.
      const persist=writes.then(async()=>{
        if(writeFailed||!actor||actor.tenant!==owner.tenant||actor.actor!==owner.actor||
          !await ledger.recordLocalFinal(actor,run.runId,externalId,status))throw Error('终态回执未确认');
      });
      writes=persist.catch(()=>{writeFailed=true;});
      await persist;
      await hooks.finalReceipt?.(run,externalId,status,actor);
    },
  },clock);}
  let pumping:Promise<number>|undefined,closing:Promise<void>|undefined;
  function pump(){
    if(ending||writeFailed)return Promise.resolve(0);
    notices.kick();
    pumping??=(async()=>{
      await writes;
      await handoff?.poll(owner);
      await queueHandoffReviews();
      if(dispatchApprovedHandoffs&&!(await controls?.read(owner))?.pauseStarts)await handoff?.dispatch(owner);
      let count=0;
      const canStart=acceptsNewRun()&&canStartLocalExecution(options.localExecutionAvailable,owner)&&!await primaryCoolingDown()&&!(await controls?.read(owner))?.pauseStarts;
      // Local stdio handles never belong to a sibling. Hosted drivers retain their recovery lookup.
      const localHandles='localHandles' in backend?backend.localHandles():undefined;
      for(const {tenant,actor,id,starts} of await ledger.due(driverId,16,canStart,{owner,localHandles,enrollment:options.hooks?.selectedEnrollment})){
        if(ending||writeFailed)break;
        if(starts&&(!acceptsNewRun()||await primaryCoolingDown()||(await controls?.read({tenant,actor}))?.pauseStarts||
          !canStartLocalExecution(options.localExecutionAvailable,{tenant,actor})))continue;
        await worker.tick({tenant,actor},id);
        await writes;
        ++count;
      }
      return count;
    })().finally(()=>{pumping=undefined;});
    return pumping;
  }
  function close(){
    ending=true;acpCatalog?.close();manualHandoff?.close();readApprovals?.close();
    return closing??=(async()=>{
      const noticeClose=notices.close();
      try{await Promise.all([closeWorker(),handoff?.close()]);}finally{await pumping?.catch(()=>undefined);await writes;await noticeClose;}
    })();
  }
  return Object.freeze({app,pump,close,startHandoff});
}
