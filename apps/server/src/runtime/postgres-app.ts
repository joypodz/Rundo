import {pgReviewSetup} from '../gateway/postgres-im-review.ts';
import {localReceiptQueue,operationReviews,maxLocalRuns} from '@rundo/core';
import {notifyCommitted} from './receipt-observers.ts';
import {createOutputHints} from '../session/output-stream.ts';
import type {Task} from '@rundo/db';
import {postgresActivityPage,postgresReplyReviews,postgresWebExtensions} from '@rundo/db/runtime-web';
import {webAcpRetry} from '../gateway/acp-retry.ts';
import {webAcpCatalog,type AcpOptionSource} from '../gateway/acp-options.ts';
import {pgFeishuFollowupReviews} from '@rundo/db/feishu-followup-reviews';
import {sendFeishuRollbackLink} from '../gateway/feishu-rollback.ts';
import {canStartLocalExecution,type LocalExecutionAvailable} from './execution-availability.ts';
import type {Driver} from '@rundo/agent-drivers';
import {createHostedPluginWorker} from './hosted-plugin-worker.ts';
import type {RundoPluginRegistry} from '@rundo/sdk';
import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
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
import {originReplies,originSetup} from '../gateway/origin-replies.ts';
import {postgresOrigins} from '@rundo/db/runtime-origins';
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

// A suspended instance serves only the static chat and bounded owner views,
// plus the normal authenticated cancellation route. No substitute write API.
function recoveryPath(method:string,path:string){
  if(method==='POST')return /^\/v1\/runtime\/tasks\/[0-9a-f-]{36}\/cancel$/.test(path);
  return method==='GET'&&(['/chat','/assets/chat.js','/assets/chat.css','/v1/runtime/tasks',
    '/v1/runtime/tasks/activity','/v1/runtime/tasks/submission-receipt'].includes(path)||
    /^\/v1\/runtime\/tasks\/[0-9a-f-]{36}(?:\/(?:status|timeline))?$/.test(path));
}

/** Optional PostgreSQL runtime, without preview or Redis dependencies. */
export function createPostgresRuntimeApp(options:Readonly<{
  store:RuntimePostgres;imAssociationGeneration?:number;owner:Principal;ownerToken:string;acpOptionSource?:AcpOptionSource;agentReadiness?:AgentReadinessProbe;handoffTarget?:HandoffRuntimeRegistration;handoffSource?:Readonly<{workspace:string;configurationRevision:string}>;rollback?:LocalRollback;localExecutionAvailable?:LocalExecutionAvailable;onCommittedWork?:()=>void;plugins?:RundoPluginRegistry;driverId:string;memoryWorkspace?:string;enableReadReview?:boolean;enableTunnel?:boolean;dingtalk?:RuntimeChannelRegistration['dingtalk'];slack?:RuntimeChannelRegistration['slack'];feishu?:RuntimeChannelRegistration['feishu'];telegram?:RuntimeChannelRegistration['telegram'];readArtifact?:RuntimeReadArtifact;clock?:()=>number;
}> & ({hooks:Hooks;hostedPlugin?:never}|{hostedPlugin:Readonly<{name:string;driver:Driver;acceptsNewRun?:()=>boolean}>;hooks?:never})){
  const {ownerToken,driverId,clock}=options;
  if(options.feishu?.reviewedTurnWorkspace||!secret.test(ownerToken)||!options.owner.tenant||!options.owner.actor||
    !validHandoffRuntimeRegistration(options.handoffTarget,driverId)||options.handoffTarget?.manual?.authorizeRateLimitFallback||
    (options.hostedPlugin&&(options.imAssociationGeneration!==undefined||options.handoffTarget||options.handoffSource||options.rollback||options.agentReadiness||options.localExecutionAvailable||options.memoryWorkspace||options.enableReadReview||options.enableTunnel||options.readArtifact||options.dingtalk||options.slack||options.feishu||options.telegram)))throw Error('运行端授权配置无效');
  if(options.memoryWorkspace&&!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(options.memoryWorkspace))
    throw Error('记忆工作区配置无效');
  const handoffSource=options.handoffSource?Object.freeze({...options.handoffSource}):undefined;
  if(handoffSource&&(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(handoffSource.workspace)||
    !/^[a-f0-9]{64}$/.test(handoffSource.configurationRevision)||
    options.memoryWorkspace&&options.memoryWorkspace!==handoffSource.workspace))
    throw Error('ACP 退出证据工作区无效');
  const owner=Object.freeze({...options.owner}),expected=digest(ownerToken);
  let ending=false;
  const writes=localReceiptQueue();
  const registration=driverId==='local-acp'?options.hooks?.selectedEnrollment:undefined;
  if(registration&&(options.memoryWorkspace&&registration.workspace!==options.memoryWorkspace||
    handoffSource&&registration.workspace!==handoffSource.workspace))throw Error('工作区登记不匹配');
  const host=registration?{...owner,...registration,
    registered:()=>options.acpOptionSource?.adapterCurrent?.()??true,
    current:()=>!ending&&!writes.suspended&&canStartLocalExecution(options.localExecutionAvailable,owner)}:undefined;
  const ledger=new PostgresRuntimeRepository(options.store,clock,options.onCommittedWork,host),app=new Hono();
  app.onError((_error,c)=>c.json({error:'Rundo 运行端暂不可用'},503));
  app.use('*',async(c,next)=>{
    if(ending||writes.suspended&&!recoveryPath(c.req.method,c.req.path))return c.json({error:'Rundo 运行端暂不可用'},503);
    return next();
  });
  app.get('/healthz',c=>c.json({ok:true}));
  mountRuntimeAssets(app);
  const outputHints=createOutputHints();
  const readApprovals=options.enableReadReview===true?createRuntimeReadApprovals(owner.actor,clock):undefined;
  const operations=operationReviews(owner,randomUUID,clock);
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
  const pendingReviews=()=>[...new Set([...operations.activeIds(),...readApprovals?.activeIds()??[]])].slice(0,maxLocalRuns);
  const origin=originSetup(options,owner,driverId,registration,shared?.workspace??handoffSource?.workspace??registration?.workspace??'default',pendingReviews);
  const origins=postgresOrigins(options.store,origin.scope);
  const replies=originReplies(options,origin.scope,origins,statusDelivery,async()=>
    writes.suspended?['slack','feishu','telegram','dingtalk']:(await controls?.read(owner))?.pausedChannels,clock);
  const receiveIm=async(who:Principal,event:Inbound,command?:ThreadCommand,audience?:'direct'|'group',signedRoot=false)=>{
    if(ending||writes.suspended)throw Error('接单已暂停');
    const provider=OperatorChannel.safeParse(event.channel);
    if(provider.success&&(await controls?.read(who))?.pausedChannels.includes(provider.data))return;
    if(command?.kind==='followup')
      return feishuFollowupReviews?.offer(who,command.target,event.thread,event.messageId,command.messageId,command.text);
    if(command?.kind==='stop'){
      const task=await ledger.flagCancel(who,command.id,{installation:event.installation,thread:event.thread});
      if(task)dispatchStop(who,task);
      return task;
    }
    if(command?.kind==='rollback'){
      if(options.rollback&&statusDelivery)await sendFeishuRollbackLink({who,event,driverId,
        task:await ledger.get(who,command.id),...statusDelivery});
      return;
    }
    // This shared ledger has no cluster-wide node directory. Don't infer no executor from this host.
    if(event.channel==='dingtalk'&&await replies.question(event))return;
    const receipt=await ledger.receive(who,event,driverId,900_000,{mode:'direct',workspace:origin.scope.workspace,
      origin:origin.route(event,audience),
      recordSignedRoot:signedRoot?imAssociation?.recordFreshSignedRoot:undefined,
      feishuRegistration:event.channel==='feishu'?reviewBinding?.registration:undefined,
      intakeNotice:intakeNotice(sender,undefined,who,event.channel)});
    if(!receipt.duplicate){
      notifyCommitted(options.onCommittedWork);
      outputHints.publish('origins');
    }
    return receipt;
  };
  const intake=runtimeChannelIntake(options,owner,receiveIm,statusDelivery?{ledger,store:statusDelivery.store,clock}:undefined,
    undefined,imAssociation?(who,event,command,audience)=>receiveIm(who,event,command,audience,true):undefined);
  app.route('/',intake.app);
  const notices=intakeReceiptPump(sender,receiptStore,owner,intake.sources,async()=>
    (await controls?.read(owner))?.pausedChannels,clock,replies.intake);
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
    const admit=async(task:Task)=>!(ending||writes.suspended)&&task.channel==='web'&&acceptedRuntimeSource(task,intake.sources)&&
        !(await controls?.read(owner))?.pauseStarts;
    await manualHandoff.proposeRateLimitHandoffs(owner,handoffSource.configurationRevision,admit);
    await manualHandoff.proposeRepeatedFailureHandoffs(owner,handoffSource,admit);
  };
  const primaryCoolingDown=()=>sourceRevision&&manualHandoff?manualHandoff.coolingDown(owner,sourceRevision):false;
  app.route('/',makeRuntimeTaskRoutes({
    outputHints,operations,origins:Object.keys(intake.sources).length?origins:undefined,dingTalkConnected:intake.stream?.connected,receiptFault:()=>writes.suspended,
    preview:host&&'preview' in backend?backend.preview:undefined,
    inWorkspace:host?(who,id)=>ledger.inWorkspace(who,id):undefined,
    activity:host?(who,lane,cursor,titles)=>postgresActivityPage(options.store,who,driverId,host.workspace,lane,
      pendingReviews(),cursor,titles,options.handoffTarget?.driverId):undefined,
    webExtensions:host?postgresWebExtensions(options.store,host):undefined,
    replyReviews:host?postgresReplyReviews(options.store,host,clock):undefined,
    registrationUnavailable:(who,id)=>ledger.registrationUnavailable(who,id),
    outputIncomplete:(who,id)=>writes.failed(id)||ledger.outputIncomplete(who,id),dispatchStop,
    imAssociation,acpCatalog,acpRetry:webAcpRetry(ledger,owner,options.acpOptionSource,options.hooks?.selectedEnrollment,handoffSource,clock),acpReview:(who,id)=>ledger.acpSelectionForReview(who,id),feishuFollowupReviews,manualHandoff,handoff:options.handoffTarget?{driverId:options.handoffTarget.driverId,store:ledger}:undefined,agentReadiness:options.agentReadiness,executionWorkspace:handoffSource?.workspace??host?.workspace,rollback:options.rollback,localExecutionAvailable:options.localExecutionAvailable,driverId,clock,controls,ledger,memories,externalSources:intake.sources,plugins:options.plugins,hostedPlugin:options.hostedPlugin?.name,statusDelivery,artifacts,readApprovals,preferences:ledger,timeline:ledger,deviceTunnel:Boolean(tunnel),authenticate}));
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
      return !ending&&!writes.suspended&&!!task&&acceptedRuntimeSource(task,intake.sources)&&!(await controls?.read(who))?.pauseStarts;
    }):undefined;
  const startHandoff=(id:string)=>handoff?.start(owner,id)??Promise.resolve('not-started' as const);
  function localWorker(hooks:Hooks):ReturnType<typeof createLocalAcpWorker>{return createLocalAcpWorker(ledger,driverId,{
    selectedEnrollment:hooks.selectedEnrollment,
    mayStartSelected:async(who):Promise<boolean>=>!ending&&!writes.suspended&&who.tenant===owner.tenant&&who.actor===owner.actor&&
      canStartLocalExecution(options.localExecutionAvailable,who)&&!await primaryCoolingDown()&&!(await controls?.read(who))?.pauseStarts,
    async bind(who,task){
      if(!acceptedRuntimeSource(task,intake.sources))return undefined;
      return hooks.bind(who,task);
    },
    exclusiveWorkspaceReady:hooks.exclusiveWorkspaceReady,
    reconcileResult:hooks.reconcileResult,reviewReadPermission:readApprovals?outputHints.observeReview(readApprovals.review):undefined,reviewCommand:outputHints.observeReview(operations.review),
    onTool(event){
      writes.append(event.runId,async()=>{
        if(await ledger.recordTool(owner,event.runId,event.externalId,event))notifyCommitted(hooks.onTool,event);
      });
    },
    onUsage(event){
      writes.append(event.runId,async()=>{
        if(await ledger.recordUsage(owner,event.runId,event.externalId,event))notifyCommitted(hooks.onUsage,event);
      },event.usdMicros!==undefined);
    },
    onTruncation(event){
      writes.append(event.runId,async()=>{
        await ledger.markOutputIncomplete(owner,event.runId,event.externalId);
      });
    },
    onText(event){
      writes.append(event.runId,async()=>{
        if(await ledger.appendOutput(owner,event.runId,event.externalId,event.messageId,event.text)){
          outputHints.publish(event.runId);notifyCommitted(hooks.onText,event);
        }
      });
    },
    retirementReceipt:handoffSource?async(receipt,actor)=>{
      if(!actor||receipt.workspace!==handoffSource.workspace||!await ledger.recordAcpRetirement(actor,{...receipt,sourceConfigurationRevision:handoffSource.configurationRevision}))
        throw Error('退出回执未确认');
    }:undefined,
    async finalReceipt(run,externalId,status,actor){
      // Commit after earlier output writes, independently of which server next reads the task.
      await writes.commit(run.runId,async()=>{
        if(!actor||actor.tenant!==owner.tenant||actor.actor!==owner.actor||
          !await ledger.recordLocalFinal(actor,run.runId,externalId,status))throw Error('终态回执未确认');
      });
      outputHints.publish(run.runId);if(options.dingtalk||options.telegram||options.feishu||options.slack)outputHints.publish('origins');replies.kick();
      await hooks.finalReceipt?.(run,externalId,status,actor);
    },
  },clock);}
  const stopping=new Map<string,Promise<void>>();
  function dispatchStop(who:Principal,task:Task){
    if(ending||task.driverId!==driverId||task.state!=='cancel_requested'||!task.externalId||
      task.cancelPending!==1||stopping.has(task.id)||!acceptedRuntimeSource(task,intake.sources)||
      !('localHandles' in backend)||!backend.localHandles().includes(task.externalId))return;
    const operation=Promise.resolve().then(async()=>{
      if(!ending)await worker.tick(who,task.id);
    }).catch(()=>{/* The process that owns the handle will poll its durable stop. */})
      .finally(()=>stopping.delete(task.id));
    stopping.set(task.id,operation);
  }
  let pumping:Promise<number>|undefined,closing:Promise<void>|undefined;
  async function reconcileStops(){
    if(!('localHandles' in backend))return 0;
    const pending=await ledger.pendingLocalStops(owner,driverId,backend.localHandles());
    for(const id of pending){
      if(ending)break;
      const task=await ledger.get(owner,id);
      if(task&&(!host||await ledger.inWorkspace(owner,id)))dispatchStop(owner,task);
    }
    return pending.length;
  }
  function pump(loop?:{onDeferredFault:()=>void}){
    if(ending)return Promise.resolve(0);
    if(!writes.suspended){notices.kick();replies.kick();}
    pumping??=(async()=>{
      if(writes.suspended)return reconcileStops();
      await writes.accounting();
      if(ending||writes.suspended)return 0;
      await handoff?.poll(owner);
      await queueHandoffReviews();
      if(dispatchApprovedHandoffs&&!(await controls?.read(owner))?.pauseStarts&&!writes.suspended)await handoff?.dispatch(owner);
      let count=0;
      const canStart=acceptsNewRun()&&canStartLocalExecution(options.localExecutionAvailable,owner)&&!await primaryCoolingDown()&&!(await controls?.read(owner))?.pauseStarts;
      // Local stdio handles never belong to a sibling. Hosted drivers retain their recovery lookup.
      const localHandles='localHandles' in backend?backend.localHandles():undefined;
      for(const {tenant,actor,id,starts,expire} of await ledger.nextBatch(driverId,16,canStart,{owner,localHandles,enrollment:options.hooks?.selectedEnrollment})){
        if(starts)await writes.accounting();
        if(ending||writes.suspended)break;
        if(expire){await ledger.expireApproval({tenant,actor},id);++count;continue;}
        if(starts&&(!acceptsNewRun()||await primaryCoolingDown()||(await controls?.read({tenant,actor}))?.pauseStarts||
          !canStartLocalExecution(options.localExecutionAvailable,{tenant,actor})))continue;
        const scope={tenant,actor};
        if('pending' in backend&&backend.pending(scope,id))continue;
        if(starts&&registration&&loop&&'dispatch' in backend)await backend.dispatch(scope,id,loop.onDeferredFault);
        else await worker.tick(scope,id);
        ++count;
      }
      return count;
    })().finally(()=>{pumping=undefined;});
    return pumping;
  }
  function close(){
    ending=true;acpCatalog?.close();manualHandoff?.close();readApprovals?.close();operations.close();
    return closing??=(async()=>{
      const noticeClose=Promise.all([notices.close(),replies.close(),intake.stream?.close()]);
      try{await Promise.all([closeWorker(),handoff?.close()]);}finally{await pumping?.catch(()=>undefined);await Promise.all(stopping.values());await writes.drain();await noticeClose;}
    })();
  }
  return Object.freeze({app,pump,close,startChannels:intake.stream?.start,startHandoff});
}
