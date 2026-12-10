import {LocalModelChat,localModelChatRoutes} from '../gateway/model-chat.ts';
import {createImAssociation} from '../gateway/im-association.ts';
import {fallbackLaunchRoutes} from '../gateway/fallback-launch.ts';
import {authorizedFallbackPump,sameFallbackProfiles} from '../session/authorized-fallback.ts';
import {fallbackRecordRoutes} from '../gateway/fallback-record.ts';
import type {Task} from '@rundo/db';
import {webAcpRetry} from '../gateway/acp-retry.ts';
import {webAcpCatalog,type AcpOptionSource} from '../gateway/acp-options.ts';
import {feishuReviewedTurnRoutes} from '../gateway/feishu-reviewed-turn.ts';
import {sqliteFeishuFollowupReviews,sqliteFeishuReviewedTurns} from '@rundo/db/feishu-followup-reviews';
import {sendFeishuRollbackLink} from '../gateway/feishu-rollback.ts';
import {canStartLocalExecution,type LocalExecutionAvailable} from './execution-availability.ts';
import type {Driver} from '@rundo/agent-drivers';
import {createHostedPluginWorker} from './hosted-plugin-worker.ts';
import type {RundoPluginRegistry} from '@rundo/sdk';
import {createHash,timingSafeEqual} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {Hono} from 'hono';
import {mountRuntimeAssets} from '../gateway/assets-routes.ts';
import type {Principal} from '@rundo/protocol';
import {SqliteRuntimeArtifacts} from '@rundo/db/runtime-artifacts';
import type {RuntimeReadArtifact} from './artifact-reader.ts';
import {SqliteRuntimeFollowups} from '@rundo/db/runtime-followups';
import {SqliteRuntimeLedger,privateSlackRuleDriver} from '@rundo/db/runtime-ledger';
import {privateSlackRuleRoutes} from '../gateway/private-slack-rules.ts';
import {SqliteTunnelStore} from '@rundo/db/tunnel-store';
import {deviceOwnerRoutes} from '../gateway/device-owner.ts';
import {devicePairingRoutes} from '../gateway/device-pairing.ts';
import {createManualHandoff} from '../session/manual-handoff.ts';
import {createHandoffAcpWorker,validHandoffRuntimeRegistration,type HandoffRuntimeRegistration} from './handoff-acp-worker.ts';
import {createLocalAcpWorker} from './local-acp-worker.ts';
import {sqliteStatusDelivery} from '@rundo/db/runtime-status-delivery';
import {sqliteIntakeReceipts} from '@rundo/db/runtime-intake-receipts';
import {intakeNotice,intakeReceiptPump} from '../gateway/intake-receipts.ts';
import {sqliteOperatorControls,OperatorChannel} from './operator-controls.ts';
import {channelStatusSender} from '../gateway/channel-status.ts';
import {acceptedRuntimeSource,feishuFollowupBinding,runtimeChannelIntake,type RuntimeChannelRegistration} from '../gateway/channel-intake.ts';
import {makeRuntimeTaskRoutes,type AgentReadinessProbe,type LocalRollback} from '../gateway/task-routes.ts';
import {makeSqliteTunnelRoutes} from '../gateway/tunnel-sqlite.ts';
import {mountLocalAcceptance,mountDevBrowserAccess,type createDevBrowserAccess} from '../security/local-acceptance.ts';
import {createRuntimeReadApprovals} from '../security/read-approvals.ts';
import {createRuntimeSessionMcp} from '../session/mcp.ts';

type Hooks=Parameters<typeof createLocalAcpWorker>[2];
type Options=Readonly<{modelChat?:LocalModelChat;db:DatabaseSync;driverId:string;owner:Principal;ownerToken:string;acceptanceRedeem?:(code:unknown)=>boolean;devBrowser?:ReturnType<typeof createDevBrowserAccess>;acpOptionSource?:AcpOptionSource;agentReadiness?:AgentReadinessProbe;handoffTarget?:HandoffRuntimeRegistration;handoffSource?:Readonly<{workspace:string;configurationRevision:string}>;rollback?:LocalRollback;localExecutionAvailable?:LocalExecutionAvailable;onCommittedWork?:()=>void;plugins?:RundoPluginRegistry;
  privateSlackRuleWorkspace?:string;memoryWorkspace?:string;tunnel?:SqliteTunnelStore;enableTunnel?:boolean;clock?:()=>number;enableReadReview?:boolean;slack?:RuntimeChannelRegistration['slack'];feishu?:RuntimeChannelRegistration['feishu'];telegram?:RuntimeChannelRegistration['telegram'];readArtifact?:RuntimeReadArtifact;orchestration?:Readonly<{workspace:string}>}> & ({hooks:Hooks;hostedPlugin?:never}|{hostedPlugin:Readonly<{name:string;driver:Driver;acceptsNewRun?:()=>boolean}>;hooks?:never});
const ownerHeaderPrefix='Bearer rundo-owner-';
const hex=/^[a-f0-9]{64}$/;
const digest=(value:string)=>createHash('sha256').update(value).digest();

/** Production composition root; the host owns the DB, listener and wake schedule. */
export function createRuntimeApp(options:Options){
  const {ownerToken,driverId,db,clock}=options;
  if(options.modelChat&&(options.hostedPlugin||options.acceptanceRedeem||driverId!=='local-acp'))throw Error('模型聊天需要私有本机运行端');
  if(!hex.test(ownerToken)||!options.owner.actor||!options.owner.tenant||options.acceptanceRedeem&&options.handoffTarget||
    !validHandoffRuntimeRegistration(options.handoffTarget,driverId)||
    (options.hostedPlugin&&(options.handoffTarget||options.acceptanceRedeem||options.handoffSource||options.rollback||options.agentReadiness||options.localExecutionAvailable||options.memoryWorkspace||options.tunnel||options.enableTunnel||options.enableReadReview||options.readArtifact||options.orchestration||
      options.slack||options.feishu||options.telegram)))throw Error('运行端授权配置无效');
  if(options.memoryWorkspace&&(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(options.memoryWorkspace)||
    (options.orchestration&&options.orchestration.workspace!==options.memoryWorkspace)))throw Error('记忆工作区配置无效');
  const tunnel=options.tunnel??(options.enableTunnel===true?new SqliteTunnelStore(db,clock):undefined);
  const handoffSource=options.handoffSource?Object.freeze({...options.handoffSource}):undefined;
  if(handoffSource&&(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(handoffSource.workspace)||
    !/^[a-f0-9]{64}$/.test(handoffSource.configurationRevision)||
    options.memoryWorkspace&&options.memoryWorkspace!==handoffSource.workspace))
    throw Error('ACP 退出证据工作区无效');
  const owner=Object.freeze({tenant:options.owner.tenant,actor:options.owner.actor});
  const expected=digest(ownerToken);
  const registered=options.hooks?.selectedEnrollment;
  if(options.memoryWorkspace&&registered&&registered.workspace!==options.memoryWorkspace)throw Error('记忆工作区登记不匹配');
  const requested=options.privateSlackRuleWorkspace,slack=options.slack;
  if(requested!==undefined&&(!slack||!registered||requested!==options.memoryWorkspace||requested!==registered.workspace||requested==='default'||
    driverId!=='local-acp'||!options.localExecutionAvailable||options.acceptanceRedeem||options.devBrowser))throw Error('Slack 私有规则审核未绑定 SQLite 本机工作区');
  // Pin source IDs, never Slack signing credentials. Source and process/workspace identity must both match on restart.
  const slackHost=requested&&slack&&registered?{slot:{...owner,...registered,team:slack.team,app:slack.app,user:slack.user,bot:slack.bot,channel:slack.channel},
    current:()=>options.localExecutionAvailable?.(owner)===true}:undefined;
  const ledger=new SqliteRuntimeLedger(db,clock,options.onCommittedWork,
    options.memoryWorkspace&&registered?{...owner,...registered}:undefined,slackHost);
  const privateRules=ledger.openPrivateSlackRules();
  const followups=new SqliteRuntimeFollowups(db,ledger,clock);
  const artifacts=options.readArtifact?{store:new SqliteRuntimeArtifacts(db,ledger),read:options.readArtifact}:undefined;
  const readApprovals=options.enableReadReview===true?createRuntimeReadApprovals(owner.actor,clock):undefined;
  const sessions=options.orchestration?createRuntimeSessionMcp(ledger,undefined,followups):undefined;
  const app=new Hono();
  let localOrigin:string|undefined;
  let closed=false,devPaused=false,requests=0,privateFirst=false;
  let pumping:Promise<number>|undefined;
  app.onError((_error,c)=>c.json({error:'Rundo 运行端暂不可用'},503));
  app.use('*',async(c,next)=>{
    if(closed||devPaused)return c.json({error:'Rundo 运行端暂不可用'},503);
    requests++;
    try{await next();}finally{requests--;}
  });
  app.get('/healthz',c=>c.json({ok:true}));
  mountRuntimeAssets(app,Boolean(options.modelChat));
  if(options.acceptanceRedeem)mountLocalAcceptance(app,options.acceptanceRedeem,ownerToken,()=>localOrigin);
  if(options.devBrowser)mountDevBrowserAccess(app,options.devBrowser,()=>localOrigin);
  async function authenticate(request:Request){
    // Owner requests and device leases use distinct credential formats and cannot be confused.
    const header=request.headers.get('authorization')??'';
    const present=header.startsWith(ownerHeaderPrefix)?header.slice(ownerHeaderPrefix.length):'';
    if(!options.devBrowser?.accepts(present,request,localOrigin)&&(!hex.test(present)||!timingSafeEqual(expected,digest(present))))return undefined;
    return owner;
  }
  const chat=options.modelChat?localModelChatRoutes(options.modelChat,owner,authenticate,()=>localOrigin):undefined;
  if(chat)app.route('/v1/runtime/model-chat',chat.app);
  if(privateRules)app.route('/v1/runtime/private-slack-rules',privateSlackRuleRoutes(privateRules,authenticate));
  const acpCatalog=webAcpCatalog(options.acpOptionSource,owner,options.hooks?.selectedEnrollment,driverId,clock);
  const controls=options.hostedPlugin?undefined:sqliteOperatorControls(db);
  const receiptStore=sqliteIntakeReceipts(db);
  const sender=channelStatusSender(options),statusDelivery=sender?{sender,store:sqliteStatusDelivery(db),cards:receiptStore.liveCards}:undefined;
  const reviewBinding=feishuFollowupBinding(options.feishu,driverId,sender?.liveBinding);
  const turnWorkspace=options.feishu?.reviewedTurnWorkspace;
  if(turnWorkspace&&(!reviewBinding?.nativeCardBinding||options.devBrowser||options.acceptanceRedeem||!registered||
    registered.workspace!==turnWorkspace||turnWorkspace==='default'||(handoffSource?.workspace??options.orchestration?.workspace)!==turnWorkspace||
    !options.localExecutionAvailable||driverId!=='local-acp'||options.hostedPlugin))throw Error('飞书补充未绑定本机工作区');
  const nativeTurns=turnWorkspace&&reviewBinding&&registered?sqliteFeishuReviewedTurns(db,reviewBinding,{...registered,
    live:(who,id):boolean=>!closed&&!devPaused&&options.localExecutionAvailable?.(who)===true&&
      'localHandles' in backend&&backend.localHandles().includes(id)},clock):undefined;
  const feishuFollowupReviews=reviewBinding?sqliteFeishuFollowupReviews(db,reviewBinding,nativeTurns?.capture):undefined;
  if(nativeTurns)app.route('/v1/runtime/tasks/:task/feishu-followup-reviews/:review/turn',
    feishuReviewedTurnRoutes(nativeTurns,owner,authenticate,()=>localOrigin,clock));
  const imAssociation=createImAssociation(options,handoffSource?.workspace??options.orchestration?.workspace,owner,driverId,clock);
  const intake=runtimeChannelIntake(options,owner,async(who,event,command)=>{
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
    return ledger.receive(who,event,driverId,900_000,{mode:'direct',workspace:handoffSource?.workspace??options.orchestration?.workspace??'default',
      feishuRegistration:event.channel==='feishu'?reviewBinding?.registration:undefined,
      intakeNotice:intakeNotice(sender,options.localExecutionAvailable,who,event.channel)});
  },
    statusDelivery?{ledger,store:statusDelivery.store,clock}:undefined,imAssociation?.observe,undefined,privateRules?async(who,request)=>{
      if(!(await controls?.read(who))?.pausedChannels.includes('slack'))privateRules.receive(who,request);
    }:undefined);
  app.route('/',intake.app);
  const notices=intakeReceiptPump(sender,receiptStore,owner,intake.sources,async()=>
    (await controls?.read(owner))?.pausedChannels,clock);
  const memories=options.memoryWorkspace?{workspace:options.memoryWorkspace,store:ledger}:undefined;
  const backend=options.hostedPlugin?
    createHostedPluginWorker(ledger,driverId,owner,options.hostedPlugin.driver,options.hostedPlugin.acceptsNewRun):localWorker(options.hooks);
  const liveSource=handoffSource&&'localHandles' in backend?{...handoffSource,
    ownsHandle:(id:string)=>backend.localHandles().includes(id)}:undefined;
  const manualHandoff=options.handoffTarget?createManualHandoff(ledger,options.handoffTarget,driverId,clock,
    artifacts?async(who,id)=>artifacts.store.list(who,id):undefined,liveSource):undefined;
  const sourceRevision=handoffSource?.configurationRevision;
  let tryAuthorized:ReturnType<typeof authorizedFallbackPump>|undefined;
  if(options.handoffTarget?.manual?.recordRateLimitConsent||options.handoffTarget?.manual?.authorizeRateLimitFallback){
    if(options.devBrowser||options.acceptanceRedeem||!handoffSource||!registered||
      registered.workspace!==handoffSource.workspace||registered.configurationRevision!==handoffSource.configurationRevision||
      !options.handoffTarget.manual.rateLimitTarget||driverId!=='local-acp'||options.handoffTarget.driverId!=='local-acp-handoff')
      throw Error('本机备用单据配置无效');
    if(options.handoffTarget.manual.authorizeRateLimitFallback){
      const reg=options.handoffTarget;
      if(reg.dispatchApproved!==true)throw Error('备用 Agent 未登记为可执行');
      const grants=ledger.openFallbackLaunches((who,i)=>!closed&&sameFallbackProfiles(who,i,handoffSource,reg));
      tryAuthorized=authorizedFallbackPump(ledger,grants,owner,handoffSource,reg,()=>closed);
      app.route('/v1/runtime/tasks/:id/fallback-launch',fallbackLaunchRoutes(grants,owner,authenticate,handoffSource,reg,clock));
    }
    if(options.handoffTarget.manual.recordRateLimitConsent)app.route('/v1/runtime/tasks/:id/fallback-record',fallbackRecordRoutes(ledger.openFallbackConsentRecords(),
      owner,authenticate,handoffSource,options.handoffTarget,clock));
  }
  const queueHandoffReviews=async()=>{
    if(!handoffSource||!manualHandoff)return;
    const admit=async(task:Task)=>!(closed)&&task.channel==='web'&&acceptedRuntimeSource(task,intake.sources)&&
        !(await controls?.read(owner))?.pauseStarts;
    await manualHandoff.proposeRateLimitHandoffs(owner,handoffSource.configurationRevision,admit,tryAuthorized);
    await manualHandoff.proposeRepeatedFailureHandoffs(owner,handoffSource,admit);
  };
  const primaryCoolingDown=()=>sourceRevision&&manualHandoff?manualHandoff.coolingDown(owner,sourceRevision):false;
  app.route('/',makeRuntimeTaskRoutes({fallbackLaunch:Boolean(tryAuthorized),privateSlackReviews:Boolean(privateRules),privateRulesUnavailable:(who,id)=>ledger.privateRulePin(who,id)===null,imAssociation,acpCatalog,acpRetry:webAcpRetry(ledger,owner,options.acpOptionSource,options.hooks?.selectedEnrollment,handoffSource,clock),acpReview:(who,id)=>ledger.acpSelectionForReview(who,id),feishuFollowupReviews,nativeTurns,nativeOrigin:()=>localOrigin,manualHandoff,handoff:options.handoffTarget?{driverId:options.handoffTarget.driverId,store:ledger}:undefined,agentReadiness:options.agentReadiness,executionWorkspace:handoffSource?.workspace,rollback:options.rollback,localExecutionAvailable:options.localExecutionAvailable,driverId,clock,controls,ledger,memories,externalSources:intake.sources,plugins:options.plugins,hostedPlugin:options.hostedPlugin?.name,deviceTunnel:Boolean(tunnel),statusDelivery,readApprovals,followups:options.hostedPlugin?undefined:followups,artifacts,plans:ledger,timeline:ledger,preferences:ledger,orchestration:options.orchestration,authenticate}));
  if(tunnel){
    app.route('/',makeSqliteTunnelRoutes(tunnel));
    app.route('/',deviceOwnerRoutes(tunnel,{get(who,id){
      const task=ledger.get(who,id);return task&&task.driverId!==privateSlackRuleDriver?{id:task.id}:undefined;
    }},authenticate));
    app.route('/',devicePairingRoutes(tunnel,authenticate,clock));
  }
  if(sessions)app.route('/',sessions.app);
  const {worker,acceptsNewRun,close:closeWorker}=backend;
  const dispatchApprovedHandoffs=options.handoffTarget?.dispatchApproved===true;
  const handoff=options.handoffTarget?createHandoffAcpWorker(ledger,options.handoffTarget.driverId,
    options.handoffTarget.lookupTarget,(who,id,externalId,status)=>ledger.recordFinal(who,id,externalId,status)&&
      (ledger.applyFinal(who,id)||ledger.get(who,id)?.state===status.state),clock,async(who,id)=>{
      const task=ledger.get(who,id);
      return !closed&&!!task&&acceptedRuntimeSource(task,intake.sources)&&!(await controls?.read(who))?.pauseStarts;
    }):undefined;
  // Private composition hook. There is deliberately no HTTP endpoint to enroll or directly start a Runner.
  const startHandoff=(id:string)=>handoff?.start(owner,id)??Promise.resolve('not-started' as const);
  function localWorker(hooks:Hooks):ReturnType<typeof createLocalAcpWorker>{return createLocalAcpWorker(ledger,driverId,{...hooks,
    privateLane:privateRules?{id:privateSlackRuleDriver,begin:privateRules.begin,consume:privateRules.consume}:undefined,
    mayStartSelected:async(who):Promise<boolean>=>!closed&&!devPaused&&who.tenant===owner.tenant&&who.actor===owner.actor&&
      canStartLocalExecution(options.localExecutionAvailable,who)&&!await primaryCoolingDown()&&!(await controls?.read(who))?.pauseStarts,
    async bind(who,task){
      if(!acceptedRuntimeSource(task,intake.sources))return undefined;
      return hooks.bind(who,task);
    },
    followups:(run,externalId,actor,maximum)=>{
      if(!actor||ledger.get(actor,run.runId)?.driverId===privateSlackRuleDriver)return;
      if(maximum!==undefined)followups.pinLimit(actor,run.runId,externalId,maximum);
      const native=ledger.get(actor,run.runId)?.channel==='feishu'?nativeTurns:undefined;
      return {
        trackNativeTools:Boolean(native),
        claim:()=>followups.claim(actor,run.runId,externalId,native?at=>native.claim(actor,run.runId,externalId,at):undefined),
        beforeSend:maximum===undefined&&!native?undefined:(id,stage,reviewedNative)=>maximum===undefined&&!reviewedNative?'valid':followups.beforeSend(actor,run.runId,externalId,id,
          native?at=>native.spend(actor,id,run.runId,externalId,at,stage):undefined),
        settle:(id,insertedId)=>{
          if(!followups.settle(actor,run.runId,externalId,id,insertedId))throw Error('后续消息回执未确认');
        },
      };
    },
    bindSessionMcp:(actor,id,stillGranted)=>localOrigin?sessions?.bind(actor,id,localOrigin,stillGranted):undefined,
    reviewReadPermission:readApprovals||hooks.reviewReadPermission?async(request,signal)=>
      ledger.get(owner,request.taskId)?.driverId===privateSlackRuleDriver?false:(readApprovals?.review??hooks.reviewReadPermission)!(request,signal):undefined,
    retirementReceipt:handoffSource?async(receipt,actor)=>{
      if(actor&&ledger.get(actor,receipt.runId)?.driverId===privateSlackRuleDriver)return;
      if(!actor||receipt.workspace!==handoffSource.workspace||!ledger.recordAcpRetirement(actor,{...receipt,sourceConfigurationRevision:handoffSource.configurationRevision}))
        throw Error('退出回执未确认');
    }:undefined,
    onText(event){
    ledger.appendOutput(owner,event.runId,event.externalId,event.messageId,event.text);
    if(!privateRules||ledger.get(owner,event.runId)?.driverId!==privateSlackRuleDriver)hooks.onText(event);
  },onTool(event){
    if(ledger.recordTool(owner,event.runId,event.externalId,event)&&(!privateRules||ledger.get(owner,event.runId)?.driverId!==privateSlackRuleDriver))hooks.onTool?.(event);
  },onUsage(event){
    if(ledger.recordUsage(owner,event.runId,event.externalId,event)&&(!privateRules||ledger.get(owner,event.runId)?.driverId!==privateSlackRuleDriver))hooks.onUsage?.(event);
  },finalReceipt(run,externalId,status,actor){
    if(!actor||!ledger.recordFinal(actor,run.runId,externalId,status))throw Error('终态回执未确认');
    if(!privateRules||ledger.get(actor,run.runId)?.driverId!==privateSlackRuleDriver)return hooks.finalReceipt?.(run,externalId,status,actor);
  }},clock);}
  function pump(){
    if(closed||devPaused)return Promise.resolve(0);
    notices.kick();
    pumping??=(async()=>{
      await handoff?.poll(owner);
      await queueHandoffReviews();
      if(dispatchApprovedHandoffs&&!(await controls?.read(owner))?.pauseStarts)await handoff?.dispatch(owner);
      let processed=0;
      const allowed=acceptsNewRun()&&canStartLocalExecution(options.localExecutionAvailable,owner)&&!await primaryCoolingDown()&&!(await controls?.read(owner))?.pauseStarts;
      const due=ledger.due(driverId,16,allowed,options.hooks?.selectedEnrollment);
      // Merge bounded lanes rather than scanning through unrelated old/rebound Slack rows.
      const scoped=privateRules?ledger.due(privateSlackRuleDriver,4,allowed,options.hooks?.selectedEnrollment):[];
      const batch=privateFirst?[...scoped.slice(0,1),...due,...scoped.slice(1)]:[...due,...scoped];
      if(allowed&&scoped.some(t=>t.starts)&&due.some(t=>t.starts))privateFirst=!privateFirst;
      for(const {tenant,actor,id,starts} of batch){
        if(closed)break;
        // Capacity can change during a batch. Avoid a durable start claim the driver cannot accept.
        if(starts&&(!acceptsNewRun()||await primaryCoolingDown()||(await controls?.read({tenant,actor}))?.pauseStarts||
          !canStartLocalExecution(options.localExecutionAvailable,{tenant,actor})))continue;
        const scope={tenant,actor};
        if(!ledger.applyFinal(scope,id))await worker.tick(scope,id);
        ++processed;
      }
      return processed;
    })().finally(()=>{pumping=undefined;});
    return pumping;
  }
  let cleanup:Promise<void>|undefined;
  function close(){
    if(cleanup)return cleanup;
    // Stop taking work before terminating the driver; the host closes SQLite after this resolves.
    closed=true;acpCatalog?.close();manualHandoff?.close();
    chat?.close();readApprovals?.close();sessions?.close();
    return cleanup=(async()=>{
      const noticeClose=notices.close();
      try{await Promise.all([closeWorker(),handoff?.close()]);}finally{await pumping?.catch(()=>undefined);await noticeClose;}
    })();
  }
  function bindLoopback(origin:string){
    if(localOrigin||!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin))throw Error('运行端地址无效');
    localOrigin=origin;
  }
  function pauseDev(intent:'switch'|'reset'|'reload'='switch'){
    if(!options.devBrowser||closed||devPaused||requests||pumping)return false;
    // Never transfer an old approval to a new configuration, or abandon an
    // attached/uncertain execution. Reset may drop only unstarted temp tasks.
    const busy=db.prepare(`SELECT 1 FROM runtime_tasks t LEFT JOIN runtime_approvals a ON a.task_id=t.id
      WHERE t.tenant=? AND t.actor=? AND (t.state IN ('submitting','running','cancel_requested') OR
      (t.state='queued' AND (?='switch' OR (?='reload' AND COALESCE(a.state,'')<>'pending')))) LIMIT 1`)
      .get(owner.tenant,owner.actor,intent,intent);
    if(busy)return false;
    devPaused=true;
    return true;
  }
  return Object.freeze({app,pump,close,bindLoopback,startHandoff,pauseDev});
}
