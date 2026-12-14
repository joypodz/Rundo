import {openManualHandoffJs} from '../runtime/manual-handoff.ts';
import {mountRollbackReviewJs} from '../runtime/rollback-review.ts';
import {composerProfilesJs} from './composer-profiles.ts';
import {composerAddJs} from './composer-add.ts';
import {operationApprovalJs} from './operation-approval.ts';
import {readComposerPreferencesJs,localReplyJs,lookupJs,sendPlanJs,replyMarksJs,chatAcpJs,chatExtensionsJs} from './browser-sources.ts';

import type {ChatSurface} from './shell.ts';
export {agentChatHtml,runtimeChatSurface,type ChatSurface} from './shell.ts';
export {agentChatCss} from './styles.ts';
import {chatNavigationJs} from './navigation.ts';
import {chatReplyReviewJs} from './reply-review.ts';
import {chatProgressJs} from './progress.ts';
import {chatAgentsJs} from './agents.ts';
import {chatWatchJs} from './watch.ts';
import {earlierRepliesJs} from './earlier.ts';
import {chatRoutingJs} from './routing.ts';
import {threadJs} from './thread.ts';
import {composerMenuJs} from './composer-menu.ts';
import {sendReviewJs} from './send-review.ts';
import {submissionJs} from './submission.ts';
import {chatComposerJs} from './composer.ts';

export {acpSelectionReviewJs,mountAcpChooserJs} from './browser-sources.ts';

export function agentChatScript(config:ChatSurface){
  return `'use strict';\nconst surface=${JSON.stringify(config)};\nconst production=surface.runtimeDetails;\n${chatAcpJs}\nconst localReply=(${localReplyJs});\nconst localLookup=(${lookupJs});\nconst planChatSend=(${sendPlanJs});\nconst replyMarks=(${replyMarksJs});\nconst mountRollbackReview=(${mountRollbackReviewJs});\nconst openManualHandoff=(${openManualHandoffJs});\n`+String.raw`
const $=id=>document.getElementById('chat-'+id);
const tasks=surface.taskPath,listPath=surface.listPath;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const digest=/^[a-f0-9]{64}$/;
const devKey='rundo:loopback-dev-session';
function tabDevToken(value){
  try{if(value===undefined)return sessionStorage.getItem(devKey);
    if(value===null)sessionStorage.removeItem(devKey);else sessionStorage.setItem(devKey,value);
  }catch{}
}
const pendingKey='rundo:loopback-dev-pending';
let pendingId,checking=false;
function tabPending(value){
  try{if(value===undefined)return sessionStorage.getItem(pendingKey);
    if(value===null)sessionStorage.removeItem(pendingKey);else sessionStorage.setItem(pendingKey,value);
  }catch{}
}
function clearPending(){pendingId=undefined;tabPending(null);}
const runningStates=new Set(['queued','submitting','running','cancel_requested']);
const labels={queued:'已接单',submitting:'等待启动确认',running:'执行中',cancel_requested:'等待停止确认',succeeded:'执行已完成',failed:'执行失败',cancelled:'已取消'};
const statusText={queued:'任务已保存，等待执行。',submitting:'Rundo 已收到，正在等待执行端确认。',running:'Agent 正在后台处理，你可以发新的任务。',cancel_requested:'已请求取消，正在等待执行端确认。',succeeded:'执行已完成。',failed:'本次任务未能完成，可在工作台查看。',cancelled:'任务已取消。'};
const rows=new Map();
let who,selected,draft,ticker,sending=false,connecting,polling,viewSignature='',lastHistory=0,focusTicket=0,lastItems=[],threadIds=[];
let talks=[],topic,talkIndex=0;
// The primary timeline belongs to this unlocked tab. A task detail is a
// temporary focus, never another conversation or an implicit send target.
let viewingTask=false,mainScroll;
let chatModel,modelHistory=[],modelTurn;
${chatComposerJs}
let executorGeneration=0;
const readComposerPreferences=(${readComposerPreferencesJs});
${composerProfilesJs}
const acp=mountAcpChooser($,session=>readInventory(session,editorProfile(),editorProfile().model,executorGeneration),
  ()=>({session:who,generation:executorGeneration}),view=>Boolean(view.session)&&activeExecutor(view.session,view.generation),
  ()=>editableComposer(),()=>{closeComposerMenu();syncComposer();syncDestination();$('message').focus();},{
    remember:rememberChoice,quick:()=>quickModel,chat:()=>Boolean(editingChat()),
    catalog:source=>{const profile=editorProfile();rememberCatalog(profile,source,!!profile.model);renderModelHeading();renderDestination();},
    levels:showLevels,levelName,leaveContinuous,
  });
${composerMenuJs}
${sendReviewJs}
let statusTask;
const showStatus=(text,task)=>{
  statusTask=task;$('status').textContent=text;
  $('status').classList.toggle('approved',task?.kind==='approve');
  $('status').classList.toggle('sr',task?.kind==='finished');
  document.body.classList.toggle('quiet',text==='已连接。');
};
$('message').addEventListener('input',()=>{
  if(['approve','ack','finished','quote','local','route'].includes(statusTask?.kind))showStatus('');
});
const failure=status=>Object.assign(Error('request failed'),{status});
let receiptFault=false;
const same=session=>who===session&&!session.signal.aborted;
const devReconnect='本机会话已失效。请在终端按 o 获取新链接。';
function ui(){
  const tag=document.querySelector('main header .tag');
  if(tag){
    tag.dataset.fake=String(Boolean(who?.fake));
    tag.title=tag.textContent=who?.fake?'Fake · 不调用真实模型':surface.badge;
  }
  $('connect').hidden=Boolean(who);$('lock').hidden=!who;$('form').hidden=!who;
  $('rail-new').disabled=$('new').disabled=!who||sending||Boolean(draft);
  $('home').disabled=!who||sending||checking;
  $('recovery').hidden=!who||!pendingId||sending;
  $('recover').disabled=checking;$('forget').disabled=checking;
  $('write-fault').hidden=!receiptFault;$('executor').hidden=!who||receiptFault||modelMode;
  $('message').readOnly=sending||Boolean(draft);acp.sync();syncDestination();syncShell();
}
function lock(message='已断开。服务器上的任务不会因断开而停止。'){
  if(operationDialog.open)operationDialog.close();clearOperation();
  stopEarlier();tailEnabled=false;tailRetry=0;tailFailures=0;
  routingEnabled=false;forgetRoute();
  receiptFault=false;
  resetSendMode();availableTarget=lastEdit=undefined;preparedDraft=false;outgoing('','');
  tabDevToken(null);clearPending();checking=false;who?.abort();who=undefined;connecting?.abort();connecting=undefined;clearTimeout(ticker);ticker=undefined;
  rows.clear();selected=draft=polling=undefined;sending=false;lastHistory=0;++focusTicket;viewSignature='';lastItems=[];threadIds=[];
  viewingTask=false;mainScroll=undefined;
  talks=[];topic=undefined;talkIndex=0;chatModel=undefined;resetDestination();
  resetShell();forgetPreferences();clearAttachments();acp.reset();closeCapsules();clearExecutor();$('acceptance').hidden=true;$('acceptance-check').disabled=false;
  $('results').hidden=true;$('thread').replaceChildren();$('thread').hidden=true;$('welcome').hidden=false;
  $('message').value='';$('token').value='';$('connect').querySelector('button').disabled=false;
  showStatus(message);ui();
}
async function request(session,path,body,timeout=4500,extra){
  const sign=AbortSignal.any([session.signal,AbortSignal.timeout(timeout),...(extra?[extra]:[])]);
  const response=await fetch(path,{method:body===undefined?'GET':'POST',signal:sign,cache:'no-store',
    redirect:'error',credentials:'omit',headers:{authorization:surface.authorizationPrefix+session.key,
    ...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
  if(!response.ok){
    const err=failure(response.status);
    if(response.status===400&&body?.op==='install'&&path===extPath){
      const data=await response.json().catch(()=>null);
      if(data?.code==='INVALID_WEB_MANIFEST'&&typeof data.field==='string'&&data.field.length<=96&&
        /^manifest(?:\.[a-zA-Z]+|\[[0-9]{1,4}\])*$/.test(data.field)&&typeof data.reason==='string'&&data.reason.length<=96)
        err.manifest=data.field+' · '+data.reason;
    }
    if(response.status===409&&path===tasks&&body){
      const data=await response.json().catch(()=>null);
      if(data?.code==='PROMPT_BUDGET_EXCEEDED'&&budgetShape(data.budget))err.budget=data.budget;
      if(data?.code==='ACP_CHOICE_UNCONFIRMED')err.choiceUnconfirmed=true;
      if(data?.code==='AGENT_CHOICE_UNCONFIRMED')err.agentUnconfirmed=true;
    }
    throw err;
  }
  return response.json();
}
function clearExecutor(){
  ++executorGeneration;
  $('executor-check').hidden=true;$('executor-check').disabled=false;
  $('agents').hidden=true;$('agents').replaceChildren();
  editorSettings=undefined;quickModel=false;
  $('executor-status').textContent=surface.executorStatus;acp.close();
  $('quick').hidden=true;$('model-list').hidden=false;
  renderDestination();
}
function closeCapsules(){
  $('destination').open=false;$('permission-pill').open=false;closeComposerMenu();
}
$('destination').addEventListener('toggle',()=>{
  if(!$('destination').open)$('permission-pill').open=false;
});
function activeExecutor(session,generation){return !modelMode&&same(session)&&generation===executorGeneration&&$('executor-pill').open;}
$('executor-close').addEventListener('click',()=>closeComposerMenu(true));
$('executor').addEventListener('click',async()=>{
  if($('executor-pill').open){closeComposerMenu(true);return;}
  if(!who||modelMode||receiptFault)return;
  const role=onceProfile?'once':'main';
  setModelPage(role,true);
  showComposerMenu($('executor'),$('executor-pill'),'end',quickModel?$('choose-model'):$('executor-close'));
  if(!production||!$('executor-pill').open)return;
  const session=who,generation=++executorGeneration;
  $('executor-status').textContent='正在读取运行端能力…';
  try{
    const capabilities=await request(session,tasks+'/features');
    if(!activeExecutor(session,generation))return;
    editorSettings=capabilities?.operatorSettings;
    setModelPage(editorRole,quickModel);
    if(editorSettings?.acpModelSelection)void loadProfileMenu();
    if(capabilities?.operatorSettings?.agentReadiness!==true){
      $('executor-status').textContent=$('acp-probe').hidden?'此运行端没有可核对的本机接入。':'可读取本机 Agent 上报的模型选项。';return;
    }
    $('executor-check').hidden=false;
    if(validProfile(editorProfile()))$('executor-status').textContent='';
  }catch{if(activeExecutor(session,generation))$('executor-status').textContent='暂时无法读取接入状态。';}
});
$('executor-check').addEventListener('click',async()=>{
  const session=who,generation=executorGeneration,button=$('executor-check');
  if(!session||!activeExecutor(session,generation)||button.hidden||button.disabled)return;
  button.disabled=true;$('executor-status').textContent='正在检查握手与认证…';
  try{
    const result=await request(session,tasks+'/agent-readiness',agentRequest(editorProfile()),5500);
    if(!activeExecutor(session,generation))return;
    if(result?.registration!=='registered'||typeof result.label!=='string'){
      $('executor-status').textContent='当前未确认可用的本机 Agent。';return;
    }
    $('executor-name').textContent=result.label.slice(0,48);acp.name();
    if(result.handshake==='version_mismatch'){
      $('executor-status').textContent='Agent 返回 ACP v1；此运行端需要 ACP v2，未检查登录。请使用支持 ACP v2 的适配器。';return;
    }
    const connection=result.handshake==='confirmed'?'握手已确认':'握手未确认';
    const auth={authenticated:'认证已确认',unauthenticated:'尚未认证',not_required:'不要求认证',unknown:'未上报认证状态'};
    $('executor-status').textContent=connection+' · '+(Object.hasOwn(auth,result.authentication)?auth[result.authentication]:auth.unknown)+($('acp-probe').hidden?'。模型和推理档位未上报。':'。可另行读取模型选项。');
  }catch{if(activeExecutor(session,generation))$('executor-status').textContent='此次连接检查未确认。';}
  finally{if(activeExecutor(session,generation))button.disabled=false;}
});
$('acceptance-check').addEventListener('click',async()=>{
  const session=who,button=$('acceptance-check'),result=$('acceptance-result');
  if(!session||$('acceptance').hidden||button.disabled)return;
  button.disabled=true;result.textContent='正在检查握手和登录状态，不会发出测试消息…';
  try{
    const state=await request(session,tasks+'/agent-readiness',{},5500);
    if(!same(session))return;
    if(state?.handshake==='version_mismatch'){
      result.textContent='Codex 适配器返回 ACP v1；此运行端需要 ACP v2。请更新适配器后再检查，无需重新登录。';
    }else if(state?.handshake!=='confirmed'){
      result.textContent='未确认 ACP 2.0 握手。请检查 Codex ACP 是否可启动、版本是否支持 ACP 2.0。';
    }else if(state.authentication==='unauthenticated'){
      result.textContent='ACP 握手正常，但 Codex 未登录。请用所选程序登录后重新检查。本机版运行 codex login，开发内置版运行 pnpm dev --login。';
    }else if(state.authentication==='authenticated'||state.authentication==='not_required'){
      result.textContent='ACP 握手正常，可以提交测试消息。收到 Codex 回复且任务完成才算验收通过。';
    }else{
      result.textContent='ACP 握手正常，但未收到明确的登录状态，不代表未登录。可以发送消息，再单独批准；Rundo 会在发送任务正文前再次核对。';
    }
  }catch{if(same(session))result.textContent='未能检查接入，请重试。';}
  finally{if(same(session))button.disabled=false;}
});
$('destination').addEventListener('keydown',event=>{
  if(event.isComposing||event.key!=='Escape')return;
  const capsule=event.target.closest?.('details.capsule');
  if(capsule?.open){event.preventDefault();capsule.open=false;capsule.querySelector('summary').focus();}
});
function record(value,id){
  const task=value?.task;
  if(!task||!uuid.test(task.id)||(id&&id!==task.id)||!Object.hasOwn(labels,task.state))throw Error('task');
  return task;
}
function acknowledgeApproval(row,value,{approvalId,actionDigest}){
  const task=value?.task;
  if(task?.id!==row.id||!Object.hasOwn(labels,task.state))return false;
  const approval=task.approval;
  if(approval?.id!==approvalId||approval.actionDigest!==actionDigest||approval.state!=='approved')return false;
  if(production&&row.inlineReply&&task.driverId==='local-acp'&&!task.cancellationRequested&&
    (task.state==='queued'||task.state==='submitting'||task.state==='running')){
    row.state=task.state;row.gate=undefined;row.review='';row.startApproved=true;row.approvalId=approvalId;
  }
  return true;
}
function parseHistory(payload){
  const items=production?payload?.items:payload?.tasks;
  if(!Array.isArray(items)||items.length>40)throw Error('history');
  // The chat lane shows Web tasks only; original IM threads remain in the scoped workbench.
  return items.filter(row=>row&&uuid.test(row.id)&&Object.hasOwn(labels,row.state)&&(!production||row.source===undefined));
}
function remember(id){
  let row=rows.get(id);
  if(!row){
    row={id,state:'queued',after:0,output:'',loaded:false};
    rows.set(id,row);
  }
  return row;
}
function rowDraft(row){return row?.pendingInput||row?.inputText;}
function pruneRows(items){
  // Only the current topic and its explicit reviews need mutable browser state.
  // History is bounded independently of the durable tasks on the server.
  for(const id of rows.keys()){
    if(rows.size<=50)break;
    if(id!==selected&&id!==progressView?.row.id&&!threadIds.includes(id)&&!items.some(item=>item.id===id)&&
      !rowDraft(rows.get(id)))rows.delete(id);
  }
}
function updateHistory(value){
  const incoming=parseHistory(value);
  // A stable Web inbox needs no second list request on every tick. Poll
  // occasionally for changes beyond that bounded window and retry after focus.
  const updateFeed=activities.open&&!$('feed').hidden&&!activityPage?.paged&&
    (Date.now()>=nextActivityCheck||JSON.stringify(lastItems)!==JSON.stringify(incoming)||activityNote.dataset.failed);
  lastItems=incoming;lastHistory=Date.now();
  const suspended=production&&value.receiptFault===true;
  tailEnabled=production&&!suspended&&value.chatTail===1;
  if(!tailEnabled)stopEarlier();
  if(receiptFault!==suspended){
    receiptFault=suspended;viewSignature='';
    if(suspended){
      closeActivity();stopWatch();closeCapsules();
      if(statusTask?.kind==='read')showStatus('');
    }
    ui();
  }
  currentBudget=production&&budgetShape(value.budget)?value.budget:undefined;
  if(!who?.sample||value.sendTarget)receiveProfiles(value.composer);
  acceptSendTarget(!suspended&&value.executionAvailability==='registered'?value.sendTarget:undefined);
  pagedActivity=production&&value.activityPages===1;
  activityInputs=pagedActivity&&value.activityInputs===true;
  configureChannels(production&&!suspended&&value.originActivity===1);
  routingEnabled=activityInputs&&tailEnabled&&value.chatRouting===1;
  $('help-supplement').hidden=!activityInputs;
  configureExtensions(!suspended&&production&&value.webExtensions===1);
  if(updateFeed)void loadActivity(false,true);
  for(const row of lastItems){
    const cached=remember(row.id);
    cached.operationPending=row.attention==='operation';
    if(cached.id===selected&&cached.loaded)continue;
    cached.state=row.state;cached.planPending=row.attention==='plan';
    if(!runningStates.has(row.state))cached.phase=undefined;
    if(cached.gate&&row.attention!=='task'&&row.approval!=='pending'){
      cached.gate=undefined;cached.review='';
    }
  }
  pruneRows(lastItems);paint();syncDestination();
}
function add(parent,tag,text,cls){
  const element=document.createElement(tag);if(cls)element.className=cls;
  if(text!==undefined)element.textContent=text;parent.append(element);return element;
}
function action(parent,label,fn,disabled=false){
  const btn=add(parent,'button',label);btn.type='button';btn.disabled=disabled;btn.addEventListener('click',fn);return btn;
}
${threadJs}
// Only an explicitly opened immutable snapshot can enable a launch. Apply the
// same execution target and model checks in the conversation and in Activity.
function bindApproval(row,task){
  const a=task.approval,p=task.promptReview;
  row.handoffReview=task.handoffReview;
  row.agentReview=agentReview(task.agentTarget,row.expectedAgent);
  row.acpReview=acpSelectionReview(task.acpSelection);
  if(row.expectedAcp&&!sameSelection(row.expectedAcp,task.acpSelection,row.workerRevision))row.acpReview=null;
  const snapshot=acpContract.selection(task.acpSelection);
  row.fullAccess=snapshot?.permission==='full';
  row.operationPending=task.operationPending===true;
  if(snapshot?.permission)row.workerMode=snapshot.permission;
  if(!row.workerDisplay&&row.agentReview!==null&&row.acpReview!==null){
    const agent=task.agentTarget?.label||registry?.primary.label||availableTarget?.label||'原任务';
    row.workerDisplay={name:[agent,snapshot?.model?.value].filter(Boolean).join(' · '),effort:snapshot?.effort?.value};
  }
  row.review=production&&typeof p?.text==='string'&&p.actionDigest===a?.actionDigest?p.text:'';
  row.gate=task.registrationUnavailable!==true&&task.privateRulesUnavailable!==true&&task.state==='queued'&&a?.state==='pending'&&uuid.test(a.id)&&digest.test(a.actionDigest)&&(!production||row.review)?
    {approvalId:a.id,actionDigest:a.actionDigest}:undefined;
}
async function inspect(session,row,ticket=focusTicket,prior=false,tail){
  if(!prior)row.receiptDue=false;
  const generation=row.outputVersion;
  const inView=()=>same(session)&&rows.get(row.id)===row&&ticket===focusTicket&&generation===row.outputVersion&&
    (prior?inMain(session)&&row.inlineReply&&threadIds.includes(row.id):selected===row.id);
  const value=await request(session,tasks+'/'+row.id+(row.origin?'?view=origin':''));
  if(!inView())return;
  const task=record(value,row.id),a=task.approval,p=task.promptReview;
  if(row.origin){
    const source=value.origin;
    if(!viewingTask||source?.id!==row.id||source.source!==row.origin.source||source.audience!==row.origin.audience||
      source.source!==task.externalRequest?.source||row.inlineReply||p&&p.text!==task.externalRequest.text)
      throw Error('origin mismatch');
    row.origin=source;row.delivery=value.statusDelivery;
    row.requestText=typeof task.externalRequest?.text==='string'?task.externalRequest.text:undefined;
    // While this explicitly opened task is settling, follow the receipt
    // without ever fetching historical output or issuing another send.
    if(a?.state==='approved'&&!runningStates.has(task.state)&&source.mode!=='manual'&&
      (row.delivery===null||row.delivery==='reserved'))row.trackDelivery??=Date.now()+15000;
    else row.trackDelivery=undefined;
  }
  const uncertain=task.localPhase==='unconfirmed'&&row.phase!=='unconfirmed';
  row.state=task.state;row.loaded=true;row.phase=task.localPhase;row.startApproved=a?.state==='approved';
  row.approvalId=row.startApproved&&task.driverId==='local-acp'&&uuid.test(a.id)?a.id:undefined;
  if(uncertain&&!prior&&directTarget){resetSendMode();ui();}
  row.unsent=production&&task.driverId==='local-acp'&&task.state==='failed'&&task.unsent===true;
  if(row.unsent)row.readComplete=true;
  // The authenticated task detail is authoritative. Reuse a complete sealed
  // page only if its final state and cursor still agree with this exact row.
  if(prior&&tail?.id===row.id&&tail.state===row.state&&!runningStates.has(row.state)&&
    tail.nextAfter===row.after&&!row.moreOutput)row.readComplete=true;
  if(task.state==='submitting'){
    row.connectingSince??=performance.now();
    row.slowStart=performance.now()-row.connectingSince>=8_000;
  }else{row.slowStart=false;row.connectingSince=undefined;}
  if(statusTask?.id===row.id&&a?.state==='approved'&&['approve','ack'].includes(statusTask.kind))
    showStatus('已记录批准。',{id:row.id,kind:'finished'});
  row.planPending=task.planPending===true;row.rollbackReview=task.rollbackReview===true;
  // A rejected launch cannot have produced a reply. Do not create an output
  // request for it, even when the user initiated this inline turn.
  if(row.state==='cancelled'&&a?.state==='rejected'&&row.inlineReply&&!row.after)row.readComplete=true;
  row.manualHandoff=task.manualHandoff===true;row.handoff=task.handoff===true;
  row.stopping=task.cancellationRequested===true&&runningStates.has(row.state);
  if(statusTask?.id===row.id&&!runningStates.has(row.state)){
    if(statusTask.kind==='approve')showStatus('已记录批准。',{id:row.id,kind:'finished'});
    else if(statusTask.kind==='cancel')showStatus(row.state==='cancelled'?'已确认取消。':'任务已结束，请核对最后状态。',{id:row.id});
  }
  bindApproval(row,task);
  row.handoffNext=uuid.test(task.handoffNext?.id??'')?task.handoffNext.id:undefined;
  if(!row.text&&!production&&typeof task.text==='string')row.text=task.text.slice(0,12000);
  row.incomplete=task.outputIncomplete===true;
  row.summary=typeof (production?task.executionSummary:task.summary)==='string'?(production?task.executionSummary:task.summary).slice(0,1000):'';
  if(task.privateRulesUnavailable===true)row.summary='私有规则与当前工作区登记不匹配；请恢复原登记，或重新提交新任务。';
  if(task.outputIncomplete===true)row.summary+=(row.summary?' · ':'')+'部分回复未能保存，内容不完整。';
  if(Number.isSafeInteger(task.unsentFollowups)&&task.unsentFollowups>0)row.summary+=(row.summary?' · ':'')+'有 '+task.unsentFollowups+' 条补充未发送。';
  if(task.registrationUnavailable===true)row.summary='无法确认原工作区和执行器。请恢复原登记或重新提交。';
  paint();pruneRows(lastItems);
  if(activeProgress(progressView)&&progressView.row===row)syncProgress(progressView);
  if(receiptFault)return;
  // Only a submitted chat turn opts in to inline output. Browsing older tasks remains explicit.
  const active=runningStates.has(row.state);
  const inline=row.inlineReply&&!row.gate&&row.state!=='queued'&&(active||!row.readComplete||row.moreOutput);
  if(!prior&&watchOutput(session,row,a?.state==='approved'))return;
  if(production&&(row.revealed||inline)){
    const after=row.after;
    const review=row.state==='succeeded'&&!prior;
    const pages=await request(session,tasks+'/'+row.id+'/output?after='+after+(review?'&review=1':'')+
      (row.inlineReply&&routingEnabled?'&turns=1':''));
    if(!inView()||(!row.revealed&&!inline)||row.after!==after)return;
    appendChunks(row,after,pages?.chunks,pages?.nextAfter,true);
    if(review&&validOpinion(pages.review,row))row.opinion=pages.review;
    row.readComplete=!active&&!row.moreOutput;
    if(row.cursorGap||row.opinion||row.readComplete)paint();
  }
}
function recover(session,error,text){
  if(!same(session))return;
  if(error?.status===401)lock(session.dev?devReconnect:'令牌失效，请重新连接。服务器任务不受影响。');
  else showStatus(text);
}
async function refreshSelected(){
  const session=who,row=selected&&rows.get(selected);
  if(!session||!row||row.acting||polling)return;
  const ticket=focusTicket,marker={},generation=row.outputVersion;polling=marker;
  const current=()=>same(session)&&ticket===focusTicket&&generation===row.outputVersion;
  try{
    await inspect(session,row,ticket);
    if(current()){
      row.readFailures=0;row.nextRead=0;
      if(statusTask?.id===row.id&&statusTask.kind==='read')showStatus('');
    }
  }catch(e){
    if(current()){
      if(e?.status===401){recover(session,e,'连接已失效。');return;}
      row.readFailures=Math.min(4,(row.readFailures||0)+1);
      row.nextRead=Date.now()+500*2**row.readFailures;
      showStatus('暂时无法读取任务。会继续尝试，不会重新发送。',{id:row.id,kind:'read'});
    }
  }
  finally{if(polling===marker)polling=undefined;}
}
function needsReplyRead(row){return !receiptFault&&(row.inlineReply||row.revealed)&&!row.gate&&(!row.readComplete||row.moreOutput);}
${earlierRepliesJs}
let scheduling;
function planRefresh(session){
  if(!same(session)||scheduling===session||document.hidden)return;
  const row=selected&&rows.get(selected);
  // Only speed up the foreground transition after a click. A slow queue or a
  // silent adapter must fall back to the usual cadence without adding timers.
  const transition=row?.fastUntil>performance.now()&&runningStates.has(row.state)&&
    (row.stopping||row.state!=='running'||watch?.id!==row.id);
  const delay=row?.nextRead>Date.now()?Math.min(1500,row.nextRead-Date.now()):
    row?.receiptDue&&runningStates.has(row.state)&&!receiptFault&&!row.acting&&!polling?0:
    row?.moreOutput&&!receiptFault?80:transition?110:row&&runningStates.has(row.state)?750:1500;
  clearTimeout(ticker);
  ticker=setTimeout(()=>void schedule(session),delay);
}
function followTransition(session,row,receiptDue=false){
  if(!same(session)||selected!==row.id||rows.get(row.id)!==row||!runningStates.has(row.state))return;
  if(receiptDue)row.receiptDue=true;
  row.fastUntil=performance.now()+580;
  planRefresh(session);
}
async function schedule(session){
  if(!same(session)||scheduling===session||document.hidden)return;
  scheduling=session;
  const row=selected&&rows.get(selected);
  // No slow detail read may hold the other turns behind it.
  if(same(session)){syncEarlier(session,true);syncChatInputs(session);}
  if(row&&!(row.nextRead>Date.now())&&(!row.loaded||runningStates.has(row.state)||row.trackDelivery>Date.now()||needsReplyRead(row)))await refreshSelected();
  if(same(session)&&Date.now()-lastHistory>3000){
    try{const value=await request(session,listPath);if(same(session))updateHistory(value);}
    catch(e){recover(session,e,'任务状态暂时无法更新。');}
  }
  if(scheduling===session)scheduling=undefined;
  planRefresh(session);
}
function releaseDetail(){
  stopWatch();stopEarlier();
  if(viewingTask)resetSendMode();
  if(!rows.get(selected)?.inlineReply)clearReply();
  if(rows.get(selected)?.origin)rows.delete(selected);
  viewingTask=false;
}
function returnToMain(){
  if(!viewingTask||!who)return;
  releaseDetail();
  selected=threadIds.at(-1);++focusTicket;polling=undefined;
  const row=selected&&rows.get(selected);
  // Do not re-enable an approval saved before opening a task detail.
  if(row?.gate){row.loaded=false;row.gate=undefined;row.review='';}
  if(statusTask)showStatus('');
  paint();pruneRows(lastItems);
  if(mainScroll!==undefined){$('stage').scrollTop=mainScroll;syncLatest();}
  mainScroll=undefined;
  syncEarlier(who);
  if(row)void refreshSelected();
  syncDestination();
}
$('home').addEventListener('click',()=>{
  if(!viewingTask||!who||sending||checking)return;
  closeRail();closeCapsules();navigateDestination();returnToMain();ui();
  $('message').focus({preventScroll:true});
});
async function open(id,append=false,origin){
  if(origin&&(append||origin.id!==id||threadIds.includes(id)))return;
  if(!who||!uuid.test(id))return;
  if(!append&&id===selected&&rows.get(id)?.loaded&&$('current')){
    // Focusing the same work is navigation, not a historical reopen. Keep
    // visible text, local questions, the stream and the unsent draft intact.
    closeRail();
    const current=$('current');
    current.scrollIntoView({block:'nearest'});
    current.focus({preventScroll:true});
    return;
  }
  if(statusTask&&statusTask.id!==id)showStatus('');
  closeRail();
  if(!append&&!viewingTask)mainScroll=stickToEnd()?undefined:$('stage').scrollTop;
  releaseDetail();
  if(!append){viewingTask=true;navigateDestination();closeCapsules();}
  else mainScroll=undefined;
  // A ninth send can sit in the queue while all eight writers are still
  // busy. Keep their replies in this topic, in addition to the recent eight.
  const ordered=append?[...threadIds.filter(key=>key!==id),id]:threadIds;
  const live=ordered.slice(0,-8).filter(key=>{
    const item=rows.get(key);
    return item?.inlineReply&&!item.readComplete&&!item.gate&&
      (item.startApproved||item.state==='submitting'||item.state==='running'||item.state==='cancel_requested');
  });
  const nextIds=append?[...live.slice(-8),...ordered.slice(-8)]:threadIds;
  for(const key of threadIds)if(!nextIds.includes(key)){
    const retired=rows.get(key);
    if(retired){clearReply(retired);retired.inlineReply=false;retired.chatInputs=undefined;retired.turns=undefined;}
  }
  threadIds=nextIds;
  selected=id;++focusTicket;polling=undefined;
  // Reopening a task moves it to the front. Polling never changes that order.
  const row=remember(id);rows.delete(id);rows.set(id,row);
  if(origin)row.origin=origin;
  if(!append){
    row.loaded=false;row.gate=undefined;row.review='';ui();
  }else syncDestination();
  paint();pruneRows(lastItems);
  if(append&&row.inlineReply&&row.startApproved)watchOutput(who,row,true);
  if(append)syncEarlier(who);
  await refreshSelected();
}
function clearReply(row=selected&&rows.get(selected)){
  if(!row)return;
  if(watch?.id===row.id)stopWatch();
  row.liveText=undefined;row.opinion=undefined;row.reviewBusy=false;row.reviewUnknown=false;
  row.preview='';row.cursorGap=false;row.revealed=false;row.after=0;row.output='';row.moreOutput=false;
  row.boundaries=undefined;row.parts=undefined;row.inputsFinal=false;row.wireTurns=undefined;
  row.readComplete=false;row.readFailures=0;row.nextRead=0;row.nextWatch=0;row.fastUntil=0;
  row.receiptDue=false;row.openedWhileStarting=false;
  row.checkDetail=false;row.newReply=false;
  row.outputVersion=(row.outputVersion??0)+1;
  if(statusTask?.id===row.id&&statusTask.kind==='read')showStatus('');
}
function clearThreadReplies(){
  forgetRoute();
  for(const id of threadIds){
    const row=rows.get(id);
    if(row){clearReply(row);row.inlineReply=false;row.chatInputs=undefined;row.turns=undefined;}
  }
}
async function mutate(row,suffix,body,pendingText){
  const session=who;
  if(!session||selected!==row.id||row.acting)return;
  const ticket=++focusTicket;
  syncEarlier(session);
  row.acting=true;paint();
  try{
    const value=await request(session,tasks+'/'+row.id+suffix,body);
    if(same(session)&&ticket===focusTicket){
      showStatus(pendingText,{id:row.id,kind:body.decision||'cancel'});
      if(production&&row.inlineReply&&body.decision==='approve'&&acknowledgeApproval(row,value,body)&&row.startApproved){
        paint();watchOutput(session,row,true);
      }
      await inspect(session,row,ticket);
    }
  }catch(e){if(ticket===focusTicket)recover(session,e,'操作未确认。正在核对状态，不会自动重试。');}
  finally{
    row.acting=false;
    if(same(session)&&ticket===focusTicket){paint();followTransition(session,row);}
    if(same(session)&&inspector?.id===row.id)void refreshInspector(inspector);
  }
}
function approvalBody(row,decision){
  return {...row.gate,decision,...(decision==='approve'&&row.fullAccess?{confirmAccess:'full'}:{})};
}
function decide(row,decision){
  if(receiptFault||!row.gate||decision==='approve'&&(row.acpReview===null||row.agentReview===null))return;
  return mutate(row,'/approval',approvalBody(row,decision),decision==='approve'?'已记录批准':'已记录拒绝。');
}
function cancel(row){return mutate(row,'/cancel',{},'已提交取消请求，最终状态以执行端确认为准。');}
async function checkPending(){
  const session=who,prior=pendingId;
  if(!session||!prior||checking||sending)return;
  checking=true;ui();showStatus('正在核对上次委派…');
  try{
    const {taskId}=await request(session,tasks+'/submission-receipt?messageId='+encodeURIComponent(prior));
    if(!same(session)||pendingId!==prior)return;
    if(typeof taskId!=='string'||!uuid.test(taskId))throw Error('invalid receipt');
    const recovered=remember(taskId);
    recovered.inlineReply=true;
    if(draft?.messageId===prior){
      recovered.text=draft.text;recovered.referenceNames=draft.referenceNames;recovered.workerDisplay=draft.workerDisplay;
      recovered.workerRevision=draft.workerRevision;$('message').value='';
    }
    if(draft?.acpChoice||draft?.acpPreset)recovered.expectedAcp=draft.acpChoice||draft.acpPreset;
    if(draft?.agentChoice)recovered.expectedAgent=draft.agentChoice;
    clearPending();draft=undefined;finishComposer();
    showStatus('找到了上次委派，没有重复提交。');
    void open(taskId,true);
  }catch(error){
    recover(session,error,'上次委派尚未确认。请先核对工作台；没有自动重发。');
  }finally{if(same(session)){checking=false;ui();}}
}
$('recover').addEventListener('click',()=>void checkPending());
$('forget').addEventListener('click',()=>{
  if(!who||!pendingId||checking||sending||
    !window.confirm('停止核对不会撤销旧委派。它可能已接单，请先查看工作台再发新任务。仍要停止核对吗？'))return;
  clearPending();draft=undefined;resetSendMode();ui();showStatus('已停止核对，未取消或重发上次委派。');
});
async function connect(key,{sample=false,fake=false,dev=false,resume=false}={}){
  if(who||connecting||!digest.test(key)){showStatus('请输入有效的 64 位本机令牌。');return;}
  const session=new AbortController();session.key=key;session.fake=fake;session.dev=dev;session.sample=sample;connecting=session;
  $('connect').querySelector('button').disabled=true;showStatus('正在连接…');
  try{
    const value=await request(session,listPath);parseHistory(value);
    if(connecting!==session||session.signal.aborted)return;
    who=session;connecting=undefined;$('token').value='';resetDestination();
    const retained=dev&&resume?tabPending():null;
    if(typeof retained==='string'&&uuid.test(retained))pendingId=retained;
    ui();updateHistory(value);
    if(production&&surface.modelChat&&!fake){
      // Discovery only reads the local registration: no prompts, provider calls, or optional fallback.
      void request(session,'/v1/runtime/model-chat').then(info=>{
        if(same(session)&&info?.provider==='ollama'&&info.destination==='http://127.0.0.1:11434'&&
          typeof info.model==='string'&&/^[a-z0-9][a-z0-9._-]{0,47}:[a-z0-9][a-z0-9._-]{0,47}$/.test(info.model)){
          chatModel=info.model;ui();
          if($('executor-pill').open)renderModelHeading();
        }
      }).catch(()=>{});
    }
    if(sample){
      $('acceptance').hidden=false;
      $('acceptance-result').textContent='可以检查 ACP 握手与 Codex 登录。';
      if(!resume&&!$('message').value){
        markPreparedDraft();$('message').value='只回复「Rundo 本机验收通过」，不要调用工具或读写文件。';
        syncComposer();showStatus('临时验收已连接。测试消息已填好，发送后再批准执行。');
      }else showStatus('临时验收已连接。可以重新检查 Codex 接入。');
    }else showStatus(fake?'已连接 Fake。此模式不调用真实 Agent 或供应商。':'已连接。');
    $('message').focus();void schedule(session);
    if(pendingId)void checkPending();
    return true;
  }catch(error){
    if(connecting===session){connecting=undefined;$('connect').querySelector('button').disabled=false;showStatus(dev&&(error?.status===401||resume)?devReconnect:'连接未确认，请检查令牌和本机服务。');}
  }
}
$('connect').addEventListener('submit',event=>{event.preventDefault();void connect($('token').value.trim());});
async function openLocalAcceptance(){
  if(!production||location.origin!==('http://127.0.0.1:'+location.port))return;
  const grant=/^#rundo-try=([a-f0-9]{48})$/.exec(location.hash)?.[1];
  if(!grant)return;
  // The one-use grant must not remain in browser history, even on error.
  window.history.replaceState(null,'',location.pathname+location.search);
  showStatus('正在连接临时验收…');
  try{
    const result=await fetch('/v1/runtime/local-acceptance/connect',{method:'POST',cache:'no-store',
      credentials:'omit',redirect:'error',headers:{'content-type':'application/json'},
      body:JSON.stringify({code:grant}),signal:AbortSignal.timeout(4000)});
    if(!result.ok)throw Error('acceptance');
    const {token}=await result.json();
    if(typeof token!=='string'||!digest.test(token))throw Error('acceptance');
    await connect(token,{sample:true});
  }catch{showStatus('验收链接已使用或过期。请停止并重新运行 pnpm dev --driver=codex。');}
}
async function openLoopbackBrowser(){
  if(!production||location.origin!==('http://127.0.0.1:'+location.port))return false;
  const address=new URL(location.href);
  const installed=address.hash.startsWith('#rundo-open=');
  const fragment=installed?address.hash.slice('#rundo-open='.length):address.hash.startsWith('#rundo-dev=')?address.hash.slice(11):null;
  const code=fragment??address.searchParams.get('dev_token');
  if(code!==null){
    if(fragment!==null)address.hash='';
    address.searchParams.delete('dev_token');
    history.replaceState(null,'',address.pathname+address.search+address.hash);
    tabDevToken(null);clearPending();
    if(!/^[a-f0-9]{48}$/.test(code)){showStatus('本机登录链接无效。请在终端按 o 获取新链接。');return true;}
    try{
      const response=await fetch(installed?'/v1/runtime/browser/connect':'/v1/runtime/dev/connect',{method:'POST',cache:'no-store',
        credentials:'omit',redirect:'error',headers:{'content-type':'application/json'},
        body:JSON.stringify({code}),signal:AbortSignal.timeout(4000)});
      if(!response.ok)throw Error();
      const {token,sample,fake,desktopDraft,desktopTask}=await response.json();
      if(typeof token!=='string'||!digest.test(token)||!await connect(token,{sample:sample===true,fake:fake===true,dev:true}))throw Error();
      tabDevToken(JSON.stringify({token,sample:sample===true,fake:fake===true}));
      if(typeof desktopDraft==='string'&&desktopDraft.trim()&&new TextEncoder().encode(desktopDraft).byteLength<=12000&&who?.key===token){
        markPreparedDraft();$('message').value=desktopDraft;syncComposer();
        showStatus('已从 Rundo 桌面带入草稿，尚未提交。请核对内容和执行范围。');
        $('message').focus();
      }else if(typeof desktopTask==='string'&&uuid.test(desktopTask)&&who?.key===token){
        await open(desktopTask);
      }
    }catch{showStatus(installed?'本机登录链接已使用或过期。请在终端按 o 获取新链接。':'开发登录链接已使用或过期。请在终端按 o 获取新链接。');}
    return true;
  }
  if(location.hash.startsWith('#rundo-try='))return false;
  const retained=tabDevToken();
  if(typeof retained==='string'){
    try{
      const saved=JSON.parse(retained);
      if(typeof saved?.token==='string'&&digest.test(saved.token)){
        if(!await connect(saved.token,{sample:saved.sample===true,fake:saved.fake===true,dev:true,resume:true}))tabDevToken(null);
        return true;
      }
    }catch{}
    tabDevToken(null);clearPending();
  }
  return false;
}
$('lock').addEventListener('click',()=>{forgetPreferences(true);lock();$('token').focus();});
function changeTopic(){
  if(sending||draft||!who)return;
  closeRail();closeActivity();releaseDetail();mainScroll=undefined;onceProfile=undefined;forgetRoute();resetDestination();ui();clearThreadReplies();
  closeCapsules();
  threadIds=[];talks=[];topic=undefined;talkIndex=0;selected=undefined;++focusTicket;paint();pruneRows(lastItems);$('message').focus();
  showStatus('已换话题。后台任务继续运行，可在「活动」中查看。',{kind:'local'});
}
$('new').addEventListener('click',changeTopic);
$('rail-new').addEventListener('click',changeTopic);
${submissionJs}
${chatNavigationJs}
${chatExtensionsJs}
${chatWatchJs}
${chatReplyReviewJs}
${chatProgressJs}
${chatRoutingJs}
${chatAgentsJs}
${composerAddJs}
${operationApprovalJs}
void openLoopbackBrowser().then(handled=>{if(!handled)void openLocalAcceptance();});
`;
}
