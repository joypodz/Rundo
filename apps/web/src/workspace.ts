import {webSessionModelsHtml,webSessionModelsScript} from './web-session-models.ts';
import {webWatchdogSettingsScript} from './web-watchdog-settings.ts';
import {webActionSettingsScript} from './web-action-settings.ts';
import {webComposerFastTextHtml,webComposerFastTextScript} from './web-composer-fast-text.ts';
import {webStepSettingsScript} from './web-step-settings.ts';
import {webDepthSettingsScript} from './web-depth-settings.ts';
import {webComposerPreferenceScript} from './web-composer-preferences.ts';
import {webWorkspaceRiskHtml,webWorkspaceRiskScript} from './web-workspace-risk.ts';
import {webSettingsHtml,webSettingsScript} from './web-settings.ts';
import {webTaskTreeHtml,webTaskDetailHtml,webTaskDetailScript} from './web-task-detail.ts';
import {webTaskTimelineHtml,webTaskTimelineScript,webMockExecutionHtml} from './web-task-timeline.ts';
import {webApprovalSettingsScript} from './web-approval-settings.ts';
import {webPulseScript} from './web-pulse.ts';
import {workspaceHeader,workspaceNavigation} from './workspace-shell.ts';
import {webTaskFollowScript} from './web-task-follow.ts';
import {webTaskScheduleHtml,webTaskScheduleScript} from './web-task-schedule.ts';
import {webTaskRoutingHtml,webTaskRoutingScript} from './web-task-routing.ts';
import {webTaskHostedHtml,webTaskHostedScript} from './web-task-hosted.ts';
import {webTaskSteerHtml,webTaskSteerScript} from './web-task-steer.ts';
import {webTaskPairingScript} from './web-task-pairing.ts';
import {webThreadPreviewScript} from './web-thread-preview.ts';
import {webPlanCardHtml,webPlanCardScript} from './web-plan-card.ts';
import {webAgentCatalogScript} from './web-agent-catalog.ts';

export const webHtml=`<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rundo Web Channel</title><link rel="stylesheet" href="/web.css">
<main>
${workspaceHeader}
<section aria-labelledby="credential-heading"><h2 id="credential-heading">本机连接</h2>
<form id="unlock-form" autocomplete="off"><label for="web-token">预览令牌</label>
<input id="web-token" type="password" required maxlength="256" autocomplete="off">
<button>连接</button><button type="button" id="lock">锁定</button></form>
<button type="button" id="inspect-runtime" disabled>查看本机功能</button>
<button type="button" id="settings-open" disabled>打开本机设置</button>
<pre id="runtime-output" aria-label="本机预览功能"></pre></section>
${workspaceNavigation}
<div class="workspace-grid">
<aside class="workspace-pane" aria-label="注意力与记录">
<section aria-labelledby="inbox-heading"><h2 id="inbox-heading">注意力收件箱</h2>
<p>待审批、待确认草案、模拟接管与恢复待核对都放在前面。完整主任务记录可在本栏筛选。</p>
<button id="inbox-read" disabled>更新收件箱</button>
<p id="inbox-feedback" role="status"></p><div id="web-inbox" aria-live="polite"></div></section>
<section aria-labelledby="history-heading"><h2 id="history-heading">Web 任务记录</h2>
<p>重新打开网页后，可以从这里找回提交过的任务。</p>
<label for="history-filter">筛选 Web 记录</label>
<select id="history-filter" disabled><option value="all">全部</option><option value="approval">待审批</option>
<option value="active">未结束</option><option value="finished">已结束</option></select>
<button id="history" disabled>读取记录</button> <button id="more" disabled>下一页</button>
<ul id="task-list" aria-label="当前页任务"></ul>
<form id="project-history-form" autocomplete="off">
<label for="project-history-id">按项目查看任务</label>
<input id="project-history-id" maxlength="40" required>
<button id="project-history-open" disabled>查看项目记录</button>
<button id="project-history-more" type="button" disabled>下一页项目记录</button>
</form>
<ul id="project-history-items"></ul></section>
${webTaskScheduleHtml}
</aside>
<div class="workspace-pane" role="region" aria-label="任务与决策">
<section aria-labelledby="submit-heading"><h2 id="submit-heading">提交任务</h2>
<form id="submit-form" autocomplete="off"><label for="web-prompt">任务内容</label>
<textarea id="web-prompt" aria-keyshortcuts="Alt+ArrowDown" rows="4" required maxlength="12000"></textarea>
<label for="web-mode">提交方式</label>
<select id="web-mode"><option value="manual">普通 Mock（保留手动子任务）</option>
<option value="direct">直连 Mock（禁止子任务，仅 SQLite）</option>
<option value="plan">智能分派 Mock（先生成待确认草案）</option></select>
<p id="composer-mode-hint" aria-live="polite"></p>
<label for="web-project">项目 ID（选填，仅 SQLite 普通 Mock）</label><input id="web-project" maxlength="40" placeholder="demo-project">
<button id="mention-open" type="button" aria-controls="mention-picker" aria-expanded="false" disabled>选择引用（@）</button>
<div id="mention-picker" role="region" aria-labelledby="mention-heading" hidden>
<h3 id="mention-heading">选择任务引用</h3>
<button id="mention-close" type="button">关闭引用选择</button>
<p id="mention-feedback" role="status"></p>
<div role="group" aria-labelledby="mention-agents-heading"><h4 id="mention-agents-heading">Agent 声明</h4>
<div id="agent-picks"></div><p id="mention-agents-empty"></p></div>
<div role="group" aria-labelledby="mention-artifacts-heading"><h4 id="mention-artifacts-heading">项目私有产物</h4>
<div id="project-artifact-picks"></div><p id="mention-artifacts-empty"></p></div>
</div>
<p id="agent-selected" aria-live="polite"></p><button id="agent-clear" type="button" hidden>移除 Agent 引用</button>
<p id="project-artifact-selected" aria-live="polite"></p>
<button id="send" disabled type="submit">提交 Mock 任务</button></form>
${webComposerFastTextHtml}</section>
${webPlanCardHtml}
<section aria-labelledby="task-heading"><h2 id="task-heading">任务状态</h2>
<form id="find-form" autocomplete="off"><label for="web-id">任务 ID</label>
<input id="web-id" maxlength="36" required spellcheck="false"><button id="find" disabled>读取任务</button></form>
<div id="task-approval" hidden><div role="group" aria-label="任务启动审批">
<p>批准启动当前任务，或拒绝此次启动。此处不确认分派计划。</p>
<div class="actions"><button id="approve" type="button" disabled>批准启动</button><button id="reject" type="button" disabled>拒绝</button></div>
</div></div>
<div class="actions"><button id="cancel" disabled>取消任务</button><button id="refresh" disabled>刷新状态</button><button id="wait" disabled>等待结果</button><button id="stop-wait" disabled>停止等待</button></div>
<p id="web-recovery" aria-live="polite"></p>
<pre id="web-task-context" aria-label="此任务显式引用的内容"></pre>
<p id="web-status" role="status">输入本机令牌后开始。</p><pre id="web-output" aria-label="任务状态、任务树和轨迹"></pre></section>
${webTaskTimelineHtml}
</div>
<div class="workspace-pane canvas" role="region" aria-labelledby="canvas-heading">
<h2 id="canvas-heading">当前任务工作台</h2>
<div class="canvas-tabs" role="tablist" aria-label="当前任务工作台分区">
<button id="canvas-tab-artifacts" role="tab" type="button" aria-selected="true" aria-controls="canvas-artifacts">产物与差异</button>
<button id="canvas-tab-execution" role="tab" type="button" aria-selected="false" aria-controls="canvas-execution" tabindex="-1">任务树与执行</button>
<button id="canvas-tab-hosted" role="tab" type="button" aria-selected="false" aria-controls="canvas-hosted" tabindex="-1">托管与模拟接管</button>
</div>
<div id="canvas-artifacts" role="tabpanel" aria-labelledby="canvas-tab-artifacts" tabindex="0">
${webTaskDetailHtml}
</div>
<div id="canvas-execution" role="tabpanel" aria-labelledby="canvas-tab-execution" tabindex="0" hidden>
${webTaskTreeHtml}
${webMockExecutionHtml}
${webSessionModelsHtml}
${webTaskSteerHtml}
${webTaskRoutingHtml}
${webWorkspaceRiskHtml}
</div>
<div id="canvas-hosted" role="tabpanel" aria-labelledby="canvas-tab-hosted" tabindex="0" hidden>
${webTaskHostedHtml}
</div>
</div>
</div>
${webSettingsHtml}
<p><a href="/console">打开只读会话控制台</a></p></main>
<script src="/web.js" defer></script></html>`;

export function webPage(reactInbox=false){
  return reactInbox?webHtml
    .replace('<main>','<link rel="stylesheet" href="/web-theme.css">\n<main class="rundo-web-built">')
    .replace('<script src="/web.js"','<script src="/web-inbox.js" defer></script><script src="/web.js"'):webHtml;
}

export const webCss=`
:root{color-scheme:light dark;font:16px/1.55 system-ui,sans-serif}
main{max-width:110rem;margin:auto;padding:2rem 1rem}
.workspace-grid{display:grid;gap:1rem;grid-template-columns:minmax(0,1fr);align-items:start}
.workspace-pane{min-width:0;overflow-wrap:anywhere}
.workspace-nav{display:flex;gap:.7rem 1rem;flex-wrap:wrap;margin:1rem 0}
.local-settings{width:min(48rem,calc(100% - 2rem));border:1px solid #888;border-radius:.75rem;padding:1.2rem}
.local-settings::backdrop{background:#0007}
.settings-title{display:flex;justify-content:space-between;align-items:start;gap:.75rem;margin-bottom:1rem}
.settings-grid{display:grid;gap:1rem}
.settings-grid>nav{display:flex;flex-wrap:wrap;gap:.5rem;align-content:start}
.settings-grid>nav [aria-pressed="true"]{font-weight:700}
@media(min-width:38rem){.settings-grid{grid-template-columns:10rem minmax(0,1fr)}.settings-grid>nav button{width:100%;text-align:start}}
.canvas>h2{margin:0 0 .75rem}
.canvas-tabs{display:flex;flex-wrap:wrap;gap:.5rem;margin-bottom:1rem}
.canvas-tabs [aria-selected="true"]{font-weight:700;border-block-end:3px solid currentColor}
.canvas [role="tabpanel"][hidden]{display:none}
.csv-scroll{max-width:100%;overflow:auto}
.csv-scroll table{border-collapse:collapse;width:max-content;max-width:100%}
.csv-scroll td{border:1px solid #8887;padding:.3rem .6rem;white-space:pre-wrap;max-width:20rem;vertical-align:top}
#markdown-body p,#markdown-body blockquote{white-space:pre-wrap}
#markdown-body blockquote{margin-inline:0;border-inline-start:3px solid #888c;padding-inline-start:.75rem}
#markdown-body h4,#markdown-body h5,#markdown-body h6{margin:.8rem 0 .4rem}
@media(min-width:74rem){
  .workspace-grid{grid-template-columns:minmax(13rem,1fr) minmax(19rem,1.45fr) minmax(25rem,2fr)}
}
header{border-bottom:2px solid currentColor;margin-bottom:1.2rem}
.eyebrow{letter-spacing:.12em;font-size:.8rem}h1{margin:.3em 0}h2{font-size:1.15rem;margin-top:0}
section{border:1px solid #8887;border-radius:.7rem;padding:1rem;margin-bottom:1rem}
form{display:grid;gap:.6rem;justify-items:start;margin-bottom:.75rem}
label{font-weight:600}input,textarea,select{box-sizing:border-box;width:100%;font:inherit;padding:.55rem}
button{font:inherit;padding:.35rem .7rem}button:not(:disabled){cursor:pointer}
.task-topology,.task-topology ul{list-style:none;margin:.4rem 0;padding-inline-start:0}
.task-topology ul{margin-inline-start:.5rem;padding-inline-start:1rem;border-inline-start:1px solid #888c}
.task-topology li{position:relative;margin:.3rem 0}
.task-topology ul>li:before{content:'';position:absolute;inset-inline-start:-1rem;top:1.1rem;width:1rem;border-top:1px solid #888c}
.task-topology button{max-width:100%;text-align:start;overflow-wrap:anywhere}
.task-topology button[aria-current="true"]{font-weight:700}
.actions{display:flex;gap:.5rem;flex-wrap:wrap}
pre{white-space:pre-wrap;overflow-wrap:anywhere;border-top:1px solid #8887;padding-top:.6rem}
`;

export function makeWebScript(source:Readonly<{channel:'web';installation:'preview';thread:'web-console'}>,reactInbox=false){
return String.raw`
'use strict';
const by=id=>document.getElementById(id);
const input=by('web-token'),prompt=by('web-prompt'),target=by('web-id');
const canvasTabs=['artifacts','execution','hosted'];
function showCanvas(name,focus=false){
  if(!canvasTabs.includes(name))return;
  for(const key of canvasTabs){
    const tab=by('canvas-tab-'+key),active=key===name;
    tab.setAttribute('aria-selected',String(active));
    tab.setAttribute('tabindex',active?'0':'-1');
    by('canvas-'+key).hidden=!active;
  }
  if(focus)by('canvas-tab-'+name).focus();
}
canvasTabs.forEach((name,index)=>{
  const tab=by('canvas-tab-'+name);
  tab.addEventListener('click',()=>showCanvas(name));
  tab.addEventListener('keydown',event=>{
    if(event.altKey||event.ctrlKey||event.metaKey)return;
    const count=canvasTabs.length;
    const move={ArrowLeft:(index+count-1)%count,ArrowRight:(index+1)%count,Home:0,End:count-1};
    if(!Object.hasOwn(move,event.key))return;
    event.preventDefault();showCanvas(canvasTabs[move[event.key]],true);
  });
});
showCanvas('artifacts');
const status=by('web-status'),output=by('web-output');
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const digest=/^[a-f0-9]{64}$/;
const projectPattern=/^[a-z0-9][a-z0-9-]{0,39}$/;
const terminal=new Set(['succeeded','failed','cancelled']);
const states=new Set(['queued','submitting','running','cancel_requested',...terminal]);
const decisions=new Set(['pending','approved','rejected','expired','withdrawn']);
let token='',operation,selected,draft,historyCursor,projectCursor;
let projectArtifacts=new Map(),agentMention,mentionEpoch=0,mentionOrigin,mentionRun,mentionText;
let composingMention=false,agentChoices=[];
const approvalElement=by('task-approval');
const approvalView=${reactInbox?'globalThis.rundoInboxView.mountTaskApproval(approvalElement)':'null'};
const approvalBindings=new WeakMap();
function pendingApproval(task){
  const a=task.approval;
  return task.state==='queued'&&a?.state==='pending'&&typeof a.id==='string'&&uuid.test(a.id)&&
    typeof a.actionDigest==='string'&&digest.test(a.actionDigest)?{id:a.id,digest:a.actionDigest}:undefined;
}
function showTaskApproval(ready){
  const snapshot=selected;
  const visible=Boolean(token&&snapshot?.id===target.value.trim()&&approvalBindings.has(snapshot));
  approvalElement.hidden=!visible;
  if(approvalView){
    if(!visible)approvalView.clear();
    else approvalView.render(ready,kind=>{if(ready&&snapshot===selected)return change(kind);});
  }else by('approve').disabled=by('reject').disabled=!(visible&&ready);
}
function controls(){
  const ready=Boolean(token&&!operation),current=Boolean(ready&&selected&&selected.id===target.value.trim());
  // Watching a task is read-only and must not take the composer offline.
  const canCompose=Boolean(token&&(!operation||operation===waiting));
  target.disabled=Boolean(operation&&operation!==waiting);
  by('inspect-runtime').disabled=by('inbox-read').disabled=!ready;
  approvalSettingsControls(ready);settingsControls(ready);composerPreferenceControls(ready);composerFastTextControls(ready);depthControls(ready);stepPoolControls(ready);actionSettingControls(ready);watchdogSettingControls(ready);
  by('send').disabled=by('web-mode').disabled=!canCompose;
  const mode=by('web-mode').value||'manual';
  by('web-project').disabled=!canCompose;
  by('send').textContent=mode==='plan'?'生成待确认草案':'提交 Mock 任务';
  by('composer-mode-hint').textContent=mode==='plan'?'只生成草案，不提交任务；请先完成当前计划的编辑。':
    mode==='direct'?'直连不创建子任务。':'';
  if(waiting&&operation===waiting)
    by('composer-mode-hint').textContent+=' 提交新任务或草案会停止跟随当前任务，但不会取消它。';

  by('mention-open').disabled=!(ready&&mode!=='plan');by('agent-clear').disabled=!ready;by('agent-clear').hidden=!agentMention;
  by('project-history-open').disabled=!ready;
  by('project-history-more').disabled=!(ready&&projectCursor);by('find').disabled=!ready;
  by('history').disabled=by('history-filter').disabled=!ready;by('more').disabled=!(ready&&historyCursor);
  showTaskApproval(current);
  by('cancel').disabled=!(current&&!terminal.has(selected.state)&&selected.state!=='cancel_requested');
  by('refresh').disabled=by('wait').disabled=!current;
  detailControls(current,selected);followControls();renderMockExecution();mockModelControls(ready);scheduleControls(ready);routingControls(ready);hostedControls(current);riskControls(ready);steerControls(current);pairingControls(ready);catalogControls(ready);threadPreviewControls(ready);planControls(ready);
}
function clearHistory(){historyCursor=undefined;by('task-list').textContent='';}
function clearProjectHistory(){projectCursor=undefined;by('project-history-items').textContent='';}
function closeMentions(restoreFocus=false){
  const origin=mentionOrigin,wasOpen=Boolean(mentionOrigin);
  mentionOrigin=mentionText=undefined;mentionEpoch++;agentChoices=[];
  if(mentionRun&&operation===mentionRun){
    mentionRun.abort();operation=undefined;
  }
  mentionRun=undefined;
  for(const id of ['agent-picks','project-artifact-picks','mention-feedback','mention-agents-empty','mention-artifacts-empty'])
    by(id).textContent='';
  by('mention-picker').hidden=true;
  by('mention-open').setAttribute('aria-expanded','false');
  if(wasOpen&&restoreFocus&&token){controls();origin.focus?.();}
}
function clearAgentMention(){
  agentMention=undefined;by('agent-selected').textContent='';syncAgentChoices();
}
function clearProjectArtifacts(){
  projectArtifacts=new Map();by('project-artifact-picks').textContent='';by('project-artifact-selected').textContent='';
}
function resetProject(){
  by('web-project').value=by('project-history-id').value='';clearProjectHistory();clearProjectArtifacts();clearAgentMention();closeMentions();
  by('web-task-context').textContent='';
}
function lock(){
  showCanvas('artifacts');
  stopPulse();resetSettings();clearComposerDefault();resetComposerFastText();clearWebDepth();clearWebSteps();clearActionSetting();clearWatchdogSetting();clearTimeline();clearApprovalSettings();clearHistory();resetProject();clearInbox();by('history-filter').value='all';clearTaskExtras();resetSchedules();resetRouting();resetHosted();resetRisk();resetSteering();resetPairing();resetCatalog();resetThreadPreview();clearPlan();by('runtime-output').textContent='';
  operation?.abort();operation=undefined;waiting=undefined;token='';selected=undefined;draft=undefined;composingMention=false;
  input.value='';prompt.value='';target.value='';by('web-mode').value='manual';output.textContent='';by('web-recovery').textContent='';
  status.textContent='已锁定。';controls();
}
by('lock').addEventListener('click',lock);
window.addEventListener('pagehide',lock);
target.addEventListener('input',()=>{
  if(selected?.id!==target.value.trim()){
    if(waiting)stopWaiting('已停止跟随原任务；没有取消原任务。');
    selected=undefined;clearTimeline();output.textContent='';by('web-recovery').textContent='';by('web-task-context').textContent='';
    clearTaskExtras();forgetMockOffer();resetHosted();resetSteering();
  }
  controls();
});
by('unlock-form').addEventListener('submit',event=>{
  event.preventDefault();
  const value=input.value.trim();
  if(!value||value.length>256||!/^[!-~]+$/.test(value))return;
  if(token&&token!==value){prompt.value='';target.value='';}
  operation?.abort();operation=undefined;waiting=undefined;token=value;input.value='';selected=undefined;draft=undefined;composingMention=false;by('web-mode').value='manual';
  resetSettings();clearComposerDefault();resetComposerFastText();clearWebDepth();clearWebSteps();clearActionSetting();clearWatchdogSetting();clearTimeline();clearApprovalSettings();clearHistory();resetProject();clearInbox();by('history-filter').value='all';clearTaskExtras();resetSchedules();resetRouting();resetHosted();resetRisk();resetSteering();resetPairing();resetCatalog();resetThreadPreview();clearPlan();by('runtime-output').textContent='';output.textContent='';by('web-recovery').textContent='';status.textContent='已载入令牌，将在首次请求时验证。';controls();startPulse(value);return Promise.all([loadComposerDefault(value),loadInboxOnce(value)]);
});
const path=id=>'/v1/tasks/'+id;
async function request(run,url,method='GET',body){
  const response=await fetch(url,{
    method,cache:'no-store',redirect:'error',credentials:'omit',signal:run.signal,
    headers:{authorization:'Bearer '+token,...(body===undefined?{}:{'content-type':'application/json'})},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  if(!response.ok){const error=Error('request');error.status=response.status;throw error;}
  const value=await response.json();
  if(operation!==run||run.signal.aborted)throw Error('stale');
  return value;
}
function record(value,expected){
  const task=value?.task;
  if(!task||!uuid.test(task.id)||!states.has(task.state)||(expected&&task.id!==expected))throw Error('task');
  return task;
}
function validatedTopology(root,rows){
  if(!Array.isArray(rows)||rows.length<1||rows.length>9)throw Error('tree bounds');
  const known=new Map();
  for(const row of rows){
    if(!row||typeof row.id!=='string'||!uuid.test(row.id)||known.has(row.id)||!states.has(row.state)||
      ![0,1,2].includes(row.depth)||!(row.approvalState===null||decisions.has(row.approvalState)))throw Error('tree node');
    if(row.depth===0){
      if(row.id!==root||row.parentId!==null||known.size)throw Error('tree root');
    }else if(known.get(row.parentId)?.depth!==row.depth-1)throw Error('tree parent');
    if(row.mockObservedMs!==undefined&&(!Number.isSafeInteger(row.mockObservedMs)||row.mockObservedMs<0||
      !['running','cancel_requested','succeeded','failed','cancelled'].includes(row.state)))throw Error('Mock execution timing');
    known.set(row.id,{id:row.id,parentId:row.parentId,depth:row.depth,state:row.state,approval:row.approvalState,
      ...(row.mockObservedMs!==undefined?{mockObservedMs:row.mockObservedMs}:{})});
  }
  return [...known.values()];
}
async function inspect(run,id){
  if(selected?.id!==id){clearMockModelView();clearRecoveredOffer();clearTimeline();by('web-recovery').textContent='';by('web-task-context').textContent='';}
  const [a,b,c]=await Promise.all([request(run,path(id)),request(run,path(id)+'/tree?mockTiming=1'),request(run,path(id)+'/trace')]);
  const task=record(a,id);
  if(operation!==run||run.signal.aborted||target.value.trim()!==id)throw Error('stale task');
  const pausedUntil=task.recovery?.pausedUntil;
  const paused=!terminal.has(task.state)&&Number.isSafeInteger(pausedUntil)&&pausedUntil>0;
  by('web-recovery').textContent=paused?'正在等原执行恢复确认；不会重新派发。':task.state==='submitting'?
    '还没有收到执行确认；不要重新提交任务。':'';

  if(!Array.isArray(c.events))throw Error('trace');
  const nodes=validatedTopology(id,b.nodes);
  const context=[];
  if(task.agentPreference!==undefined){
    if(typeof task.agentPreference!=='string'||task.agentPreference.length>64||!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(task.agentPreference))throw Error('Agent metadata');
    context.push('@'+task.agentPreference+'（仅声明引用，仍由 Mock 执行）');
  }
  if(typeof task.projectId==='string'&&projectPattern.test(task.projectId)){
    const value=await request(run,'/v1/mock/web-project-tasks/'+id+'/context');
    if(operation!==run||run.signal.aborted||target.value.trim()!==id||!Array.isArray(value?.artifacts)||value.artifacts.length>3||
      !value.artifacts.every(validProjectArtifact))throw Error('project context');
    context.push(...value.artifacts.map(r=>r.name+' · '+r.bytes+' 字节（引用）'));
  }
  if(task.mockWatchdogStopRequested===true){
    context.push(task.state==='cancel_requested'?'连续错误保护已请求停止，执行端尚未确认。':'连续错误保护曾请求停止；最终结果以任务状态为准。');
  }
  if(task.childDepthLimit===1)context.push('此任务树最多 1 层子任务。');
  if(task.mockActionBudget!==undefined){
    const {limit,used}=task.mockActionBudget??{};
    if(!Number.isInteger(limit)||limit<1||limit>30||!Number.isInteger(used)||used<0||used>limit)throw Error('Mock action budget');
    context.push('Mock 动作已用 '+used+' / '+limit+'（仅子任务与转向，不是计费）');
  }
  by('web-task-context').textContent=context.join('\n');
  const previous=selected?.id===id?selected:undefined;
  if(a.mockSessionModels!==true)clearMockModelView();
  if(a.mockChildLog!==true||task.driverId!=='preview-mock')clearChildLog();
  if(task.driverId!=='preview-mock')clearProvenance();
  else invalidateProvenance();
  selected={id,state:task.state,...(task.driverId==='preview-mock'?{mockProvenance:true}:{}),...(a.mockChildLog===true&&task.driverId==='preview-mock'?{mockChildLog:true}:{}),...(a.mockSessionModels===true?{mockSessionModels:true}:{}),...(task.mode==='direct'?{mode:'direct'}:{}),...(task.childDepthBlocked===true?{childDepthBlocked:true}:{}),
    ...(typeof task.projectId==='string'&&projectPattern.test(task.projectId)?{projectId:task.projectId}:{}),approval:decisions.has(task.approval?.state)?task.approval.state:null};
  const binding=pendingApproval(task);
  if(binding)approvalBindings.set(selected,binding);
  renderDetail(id,nodes);
  const events=c.events.slice(0,50).filter(e=>e&&Number.isSafeInteger(e.seq)&&
    (e.kind==='approval'?decisions.has(e.state):['state','snapshot'].includes(e.kind)&&states.has(e.state)))
    .map(e=>({seq:e.seq,kind:e.kind,state:e.state}));
  const cursor=events.every((e,i)=>e.seq===i+1)?events.length:0;
  selected.cursor=Math.max(cursor,previous?.cursor??0);
  selected.traceMore=c.hasMore===true;
  mockExecutionTask=task.driverId==='preview-mock'?id:undefined;
  recordTimeline(id,events);

  output.textContent=JSON.stringify({...selected,
    ...(paused?{recovery:{pausedUntil}}:{}),
    ...(terminal.has(task.state)&&typeof task.summary==='string'?{summary:task.summary.slice(0,500)}:{}),
    nodes,
    events,
  },null,2);
  return task.state;
}
async function act(work,ms=5000){
  if(!token||operation)return;
  const run=new AbortController();operation=run;controls();status.textContent='处理中…';settingsFeedback(status.textContent);
  const timer=setTimeout(()=>run.abort(),ms);
  try{
    const message=await work(run);
    if(operation===run){status.textContent=message;settingsFeedback(message);}
  }catch(error){
    if(operation===run&&[401,404].includes(error.status)){clearMockModelView();clearTimeline();}
    if(operation===run)status.textContent=error.status===401?'令牌未通过验证。':
      error.status===409?'状态已变化，请刷新后再操作。':
      '没有取得确认。可刷新任务；若提交未确认，保持原内容再次提交会使用同一个请求 ID。';
    if(operation===run)settingsFeedback(status.textContent);
  }finally{
    clearTimeout(timer);
    if(operation===run){operation=undefined;controls();}
  }
}
by('inspect-runtime').addEventListener('click',()=>act(async run=>{
  const info=await request(run,'/v1/mock/capabilities');
  if(info?.v!==1||info.mode!=='mock-only'||info.realProviders!==false||
    !['sqlite','postgres'].includes(info.storage))throw Error('runtime');
  const label={children:'子任务',schedules:'只读定时任务',scheduleSnapshots:'PostgreSQL 只读巡检快照',pairing:'设备配对',
    deviceOffers:'模拟设备指派',artifacts:'私有产物',agentCatalog:'本机 Agent 声明',
    hostedReservations:'托管沙盒租约演练',hostedCredentialRehearsal:'合成凭据演练',fastText:'本机短文本'};
  const flags=Object.entries(label).map(([flag,title])=>title+'：'+(info.local?.[flag]===true?'可用':'未开启'));
  flags.push('运行中模拟转向：'+(info.driver?.steering===true?'可用':'未开启'));
  by('runtime-output').textContent=[
    '存储：'+(info.storage==='sqlite'?'SQLite（默认）':'PostgreSQL（可选）'),
    '运行模式：仅 Mock，不连接真实服务',...flags,
  ].join('\n');
  return '已核对当前预览实例的功能。';
}));
function validProjectArtifact(row){
  return row&&typeof row.ref==='string'&&row.ref.startsWith('artifact://')&&uuid.test(row.ref.slice(11))&&
    typeof row.name==='string'&&row.name.length<=80&&Number.isSafeInteger(row.bytes)&&row.bytes>=1&&row.bytes<=16384;
}
const canPickProject=(id,mode)=>projectPattern.test(id)&&['manual',''].includes(mode);
function consumeMentionTrigger(){
  if(typeof mentionText==='string'&&prompt.value===mentionText&&mentionText.endsWith('@')){
    prompt.value=mentionText.slice(0,-1);mentionText=undefined;
  }
}
function syncAgentChoices(){
  for(const {name,button} of agentChoices)button.setAttribute('aria-pressed',String(agentMention===name));
}
async function renderProjectMentions(run,projectId,epoch){
  const result=await request(run,'/v1/mock/web-project-artifacts?projectId='+projectId);
  if(epoch!==mentionEpoch||projectId!==by('web-project').value.trim())return;
  if(result?.projectId!==projectId||!Array.isArray(result.artifacts)||
    result.artifacts.length>20||!result.artifacts.every(validProjectArtifact))throw Error('project artifact list');
  const picker=by('project-artifact-picks');
  for(const item of result.artifacts){
    const select=document.createElement('button');select.type='button';select.textContent='引用产物：'+item.name;
    select.setAttribute('aria-pressed',String(projectArtifacts.has(item.ref)));
    select.addEventListener('click',()=>{
      if(operation||!token||epoch!==mentionEpoch||projectId!==by('web-project').value.trim()||
        !canPickProject(projectId,by('web-mode').value))return;
      if(projectArtifacts.has(item.ref))projectArtifacts.delete(item.ref);
      else if(projectArtifacts.size>=3){status.textContent='一次最多引用 3 份产物。';return;}
      else{projectArtifacts.set(item.ref,item.name);consumeMentionTrigger();}
      select.setAttribute('aria-pressed',String(projectArtifacts.has(item.ref)));
      by('project-artifact-selected').textContent=[...projectArtifacts.values()].join('、');
    });
    picker.append(select);
  }
  return result.artifacts.length;
}
function openMentions(origin,focus){
  if(!token||operation||by('web-mode').value==='plan')return;
  const projectId=by('web-project').value.trim(),project=canPickProject(projectId,by('web-mode').value);
  closeMentions();
  const epoch=mentionEpoch;
  mentionOrigin=origin;mentionText=prompt.value;
  by('mention-picker').hidden=false;
  by('mention-open').setAttribute('aria-expanded','true');
  by('mention-feedback').textContent='正在读取可选引用…';
  if(focus)by('mention-close').focus?.();
  return act(async run=>{
    mentionRun=run;
    try{
      const cap=await request(run,'/v1/mock/capabilities');
      if(epoch!==mentionEpoch)return '已关闭引用选择。';
      if(cap?.mode!=='mock-only'||cap.realProviders!==false||cap.storage!=='sqlite'||cap.driver?.id!=='preview-mock'){
        by('mention-feedback').textContent='当前预览不提供可选引用。';
        return by('mention-feedback').textContent;
      }
      let agents=[];
      if(cap.local?.agentCatalog===true)agents=decodeWebAgentCatalog(await request(run,'/v1/mock/agents'));
      if(epoch!==mentionEpoch)return '已关闭引用选择。';
      const picker=by('agent-picks');
      for(const agent of agents){
        const button=document.createElement('button');
        button.type='button';button.textContent='引用 Agent：'+agent.name;
        button.addEventListener('click',()=>{
          if(!token||operation||epoch!==mentionEpoch||by('web-mode').value==='plan')return;
          if(agentMention===agent.name)clearAgentMention();
          else{
            agentMention=agent.name;consumeMentionTrigger();
            by('agent-selected').textContent='@'+agent.name+'（仅引用，仍由 Mock 执行）';
          }
          syncAgentChoices();controls();
        });
        agentChoices.push({name:agent.name,button});picker.append(button);
      }
      syncAgentChoices();
      by('mention-agents-empty').textContent=agents.length?'':'没有可引用的 Agent 声明。';
      const count=project?await renderProjectMentions(run,projectId,epoch):0;
      if(epoch!==mentionEpoch)return '已关闭引用选择。';
      by('mention-artifacts-empty').textContent=project?(count?'':'此项目没有可引用的产物。'):
        '普通 Mock 模式下填写项目 ID 后可选择产物。文件须先明确导入为项目私有产物。';
      by('mention-feedback').textContent='请选择引用。不会读取产物原文或运行已登记 Agent。';
      return by('mention-feedback').textContent;
    }catch(error){
      if(epoch===mentionEpoch)by('mention-feedback').textContent='无法读取引用，请关闭后重试。';
      throw error;
    }finally{if(mentionRun===run)mentionRun=undefined;}
  });
}
for(const field of ['web-project','web-mode'])by(field).addEventListener('change',()=>{
  if(field==='web-mode'){composeModeTouched=true;if(by(field).value==='plan')clearAgentMention();}
  clearProjectArtifacts();closeMentions();controls();
});
by('web-project').addEventListener('input',()=>{clearProjectArtifacts();closeMentions();controls();});
by('mention-open').addEventListener('click',()=>mentionOrigin?closeMentions(true):openMentions(by('mention-open'),true));
by('mention-close').addEventListener('click',()=>closeMentions(true));
by('agent-clear').addEventListener('click',()=>{if(!operation){clearAgentMention();controls();}});
prompt.addEventListener('compositionstart',()=>{composingMention=true;});
prompt.addEventListener('compositionend',()=>{composingMention=false;});
prompt.addEventListener('input',event=>{
  clearComposerFastTextResult();
  if(!composingMention&&!event.isComposing&&prompt.value.endsWith('@'))return openMentions(prompt,false);
});
function handleMentionKey(event,fromPrompt=false){
  if(event.isComposing||composingMention||event.keyCode===229)return;
  if(event.key==='Escape'&&mentionOrigin){event.preventDefault();closeMentions(true);return;}
  if(fromPrompt&&token&&by('web-mode').value!=='plan'&&(!operation||mentionOrigin)&&
    event.key==='ArrowDown'&&event.altKey&&!event.ctrlKey&&!event.metaKey){
    event.preventDefault();
    if(mentionOrigin)by('mention-close').focus?.();
    else return openMentions(prompt,true);
  }
}
prompt.addEventListener('keydown',event=>handleMentionKey(event,true));
by('mention-picker').addEventListener('keydown',event=>handleMentionKey(event));
by('submit-form').addEventListener('submit',event=>{
  event.preventDefault();
  const text=prompt.value.trim(),mode=by('web-mode').value||'manual',projectId=by('web-project').value.trim(),
    artifactRefs=[...projectArtifacts.keys()].sort(),agent=agentMention;
  if(!text||text.length>12000||!['manual','direct','plan'].includes(mode))return;
  if(mode==='plan'&&(text.length>4000||projectId||artifactRefs.length||agent)){
    status.textContent='模拟计划只接受最多 4000 字符的任务目标。请先清除项目和 Agent 或产物引用。';return;
  }
  if(mode==='plan'&&planDirty){
    status.textContent='当前计划仍有未保存的调整。请先保存或重新读取当前计划。';return;
  }
  if(projectId&&(!projectPattern.test(projectId)||mode==='direct')){
    status.textContent='项目 ID 只接受小写字母、数字及连字符，仅用于普通 Mock。';return;
  }
  // Validate first; an invalid attempt should not detach the existing stream.
  if(waiting&&operation===waiting)stopWaiting('已停止跟随原任务；没有取消原任务。');
  return act(async run=>{
    // Never silently reroute a submission whose acknowledgement may have been lost.
    if(draft?.text===text&&(draft.mode!==mode||draft.projectId!==projectId||draft.agent!==agent||JSON.stringify(draft.artifactRefs)!==JSON.stringify(artifactRefs)))return '原提交尚未确认，请先用原方式重试。';
    if(!draft||draft.text!==text)draft={text,mode,projectId,artifactRefs,agent,messageId:crypto.randomUUID()};
    if(mode==='plan'){
      if(!await planAvailable(run)){draft=undefined;return '此预览不支持模拟分派计划；没有提交。';}
      const result=await request(run,planBase,'POST',{prompt:text,requestId:draft.messageId});
      showPlan(result);planConfirmDraft=undefined;draft=undefined;
      clearProjectArtifacts();clearAgentMention();closeMentions();prompt.value='';clearComposerFastTextResult();
      composeModeTouched=false;applyComposerDefault();
      by('plan-id').focus?.();
      return currentPlan.state==='draft'?'草案已保存，尚未提交任何任务。':'已读取之前确认过的计划。';
    }
    if(mode==='direct'||projectId||agent){
      const cap=await request(run,'/v1/mock/capabilities');
      if(cap?.mode!=='mock-only'||cap.realProviders!==false||cap.storage!=='sqlite'||cap.driver?.id!=='preview-mock'){
        draft=undefined;return '当前预览未开启此提交方式；没有提交。';
      }
    }
    const payload=agent?await request(run,'/v1/mock/web-referenced-task','POST',{
      requestId:draft.messageId,prompt:text,mode,projectId:projectId||undefined,artifactRefs,agent}):
      mode==='direct'?await request(run,'/v1/mock/web-direct','POST',{requestId:draft.messageId,prompt:text}):
      projectId?await request(run,'/v1/mock/web-project-tasks','POST',{requestId:draft.messageId,prompt:text,projectId,artifactRefs:draft.artifactRefs}):
      await request(run,'/v1/tasks','POST',{...${JSON.stringify(source)},text,messageId:draft.messageId});
    const {id,state}=record(payload);
    draft=undefined;clearProjectArtifacts();clearAgentMention();closeMentions();prompt.value='';clearComposerFastTextResult();target.value=id;
    composeModeTouched=false;applyComposerDefault();
    if(selected?.id!==id){
      selected=undefined;clearTimeline();by('web-task-context').textContent=by('web-recovery').textContent='';
      clearTaskExtras();forgetMockOffer();resetHosted();resetSteering();
    }
    output.textContent=JSON.stringify({id,state},null,2);
    status.textContent='已接单，正在读取详情。';
    try{await inspect(run,id);}
    catch{return '已接单，暂时无法读取详情。请用上方任务 ID 读取任务，不必重新提交。';}
    return '已接单。状态和审批要求见下方。';
  });
});
function view(event){
  event?.preventDefault();
  const id=target.value.trim();
  if(!uuid.test(id))return;
  return act(async run=>{await inspect(run,id);return '已读取状态。';});
}
const inboxPath='/v1/web/inbox';
const inboxElement=by('web-inbox');
const inboxView=${reactInbox?'globalThis.rundoInboxView.mount(inboxElement)':'null'};
function renderInboxSections(sections){
  if(inboxView){inboxView.render(sections);return;}
  // Source preview keeps the same validated presentation model without a build step.
  inboxElement.textContent='';
  function viewRow(row){
    if(!row.open)return row.text;
    const button=document.createElement('button');button.type='button';button.textContent=row.text;
    button.addEventListener('click',row.open);return button;
  }
  for(const section of sections){
    const heading=document.createElement('h3');heading.textContent=section.title;inboxElement.append(heading);
    if(section.summary){for(const row of section.rows)inboxElement.append(viewRow(row));continue;}
    const list=document.createElement('ul');
    for(const row of section.rows){
      const item=document.createElement('li');item.append(viewRow(row));list.append(item);
    }
    inboxElement.append(list);
  }
}
let inboxLoader;
function stopInboxLoad(){inboxLoader?.abort();inboxLoader=undefined;}
function clearInbox(){
  stopInboxLoad();
  if(inboxView)inboxView.clear();else inboxElement.textContent='';
  by('inbox-feedback').textContent='';
}
async function loadInboxOnce(credential){
  stopInboxLoad();
  const loader=new AbortController();inboxLoader=loader;
  const current=()=>inboxLoader===loader&&token===credential;
  const timer=setTimeout(()=>loader.abort(),5000);
  by('inbox-feedback').textContent='正在读取注意力收件箱…';
  try{
    const response=await fetch(inboxPath,{method:'GET',headers:{authorization:'Bearer '+credential},
      redirect:'error',cache:'no-store',credentials:'omit',signal:loader.signal});
    if(!response.ok){
      if(current())by('inbox-feedback').textContent=response.status===401?'预览令牌未通过验证。':'暂时无法读取，可手动更新。';
      return;
    }
    const inbox=await response.json();
    if(current()&&!loader.signal.aborted)renderInbox(inbox);
  }catch{
    if(current())by('inbox-feedback').textContent='暂时无法读取，可手动更新。';
  }finally{
    clearTimeout(timer);
    if(current()){
      if(loader.signal.aborted)by('inbox-feedback').textContent='暂时无法读取，可手动更新。';
      inboxLoader=undefined;
    }
  }
}
function renderInbox({groups,pendingPlans=[],hasMorePlans=false,schedules=null,mockHandoffs=[]}){
  const expected=['human_required','running','info'],labels=['需要核对','后台进行中','已结束'];
  if(!Array.isArray(groups)||groups.length!==3||typeof hasMorePlans!=='boolean'||!Array.isArray(pendingPlans)||pendingPlans.length>10||
    !pendingPlans.every(row=>row&&typeof row.id==='string'&&uuid.test(row.id)&&
      Number.isSafeInteger(row.revision)&&row.revision>=1&&row.revision<=1000))throw Error('inbox');
  if(!Array.isArray(mockHandoffs)||mockHandoffs.length>10||!mockHandoffs.every(row=>row&&
    [row.id,row.taskId,row.leaseId].every(x=>typeof x==='string'&&uuid.test(x))&&
    (row.state==='pending'&&row.revision===1||row.state==='held'&&row.revision===2)))throw Error('Mock handoff inbox');
  if(schedules!==null&&(!Number.isSafeInteger(schedules.scheduled)||schedules.scheduled<0||schedules.scheduled>16||
    !Number.isSafeInteger(schedules.observePending)||schedules.observePending<0||schedules.observePending>128))throw Error('schedules');
  const valid=groups.every((group,i)=>group?.attention===expected[i]&&typeof group.hasMore==='boolean'&&
    Array.isArray(group.tasks)&&group.tasks.length<=10&&group.tasks.every(row=>row&&uuid.test(row.id)&&states.has(row.state)&&(row.child===undefined||(i===0&&row.child===true))&&
      (row.reason===undefined||(i===0&&row.reason==='recovery'&&['submitting','running','cancel_requested'].includes(row.state)&&row.approval!=='pending'))&&
      (i===0?(row.reason==='recovery'||row.state==='queued'&&row.approval==='pending'):
        i===1?!terminal.has(row.state)&&row.approval!=='pending':terminal.has(row.state))));
  if(!valid)throw Error('inbox');
  const sections=[];
  groups.forEach((group,i)=>{
    if(i===2&&schedules){
      sections.push({key:'schedules',title:'定时巡检',summary:true,rows:[{
        key:'summary',text:'巡检 '+schedules.scheduled+' 项 · 待复核观察 '+schedules.observePending+' 条',
        open:()=>act(async run=>{const message=await listSchedules(run,true);by('schedule-list').focus?.();return message;}),
      }]});
    }
    const rows=[];
    if(i===0)for(const card of mockHandoffs)rows.push({key:'handoff:'+card.id,
      text:(card.state==='held'?'查看待交还演练 ':'查看待接管演练 ')+card.taskId,open:()=>openInboxHandoff(card)});
    if(i===0)for(const plan of pendingPlans)rows.push({key:'plan:'+plan.id,
      text:'查看待确认计划 '+plan.id+'（版本 '+plan.revision+'）',open:()=>{if(!operation)return openInboxPlan(plan.id);}});
    if(i===0&&hasMorePlans)rows.push({key:'more-plans',text:'还有待确认计划；可按计划 ID 查找。'});
    for(const row of group.tasks)rows.push({key:'task:'+row.id,
      text:(row.child?'子任务 ':'')+row.id+' · '+(row.reason==='recovery'?'恢复待核对（未重新派发）':row.state),
      open:()=>{if(operation)return;target.value=row.id;return view();}});
    if((!group.tasks.length&&(i!==0||!pendingPlans.length&&!mockHandoffs.length))||group.hasMore)
      rows.push({key:'count',text:group.hasMore?'更多主任务可用本栏筛选；子任务也可从主任务打开。':'暂无任务。'});
    sections.push({key:expected[i],title:labels[i],rows});
  });
  renderInboxSections(sections);
  by('inbox-feedback').textContent='';
}
by('inbox-read').addEventListener('click',()=>act(async run=>{
  stopInboxLoad();
  by('inbox-feedback').textContent='';
  renderInbox(await request(run,inboxPath));
  return '已更新注意力收件箱。';
}));
function history(next){
  return act(async run=>{
    const after=next?historyCursor:undefined,filter=by('history-filter').value;
    if(!['all','approval','active','finished'].includes(filter))throw Error('filter');
    const {tasks,nextAfter}=await request(run,'/v1/web/tasks?filter='+filter+(after?'&after='+after:''));
    if(by('history-filter').value!==filter)throw Error('stale filter');
    if(!Array.isArray(tasks)||tasks.length>30||!(nextAfter===null||uuid.test(nextAfter)))throw Error('history');
    const list=by('task-list');list.textContent='';
    for(const row of tasks){
      if(!row||!uuid.test(row.id)||!states.has(row.state))throw Error('history row');
      const cell=document.createElement('li'),open=document.createElement('button');
      open.type='button';open.textContent=row.id+' · '+row.state;
      open.addEventListener('click',()=>{if(operation)return;target.value=row.id;return view();});
      cell.append(open);list.append(cell);
    }
    historyCursor=nextAfter;
    return tasks.length?'已读取 Web 任务记录。':'没有 Web 任务记录。';
  });
}
function projectHistory(next){
  const projectId=by('project-history-id').value.trim();
  if(!projectPattern.test(projectId)){status.textContent='请输入合法的项目 ID。';return;}
  return act(async run=>{
    const cap=await request(run,'/v1/mock/capabilities');
    if(cap?.mode!=='mock-only'||cap.realProviders!==false||cap.storage!=='sqlite'||cap.driver?.id!=='preview-mock')
      return '当前预览不提供项目记录。';
    const after=next?projectCursor:undefined;
    const value=await request(run,'/v1/mock/web-project-tasks?projectId='+projectId+(after?'&after='+after:''));
    if(projectId!==by('project-history-id').value.trim()||value?.projectId!==projectId||!Array.isArray(value.tasks)||
      value.tasks.length>30||!(value.nextAfter===null||uuid.test(value.nextAfter))||
      !value.tasks.every(row=>row&&uuid.test(row.id)&&states.has(row.state)))throw Error('project history');
    const list=by('project-history-items');list.textContent='';
    for(const row of value.tasks){
      const item=document.createElement('li'),open=document.createElement('button');
      open.type='button';open.textContent=row.id+' · '+row.state;
      open.addEventListener('click',()=>{if(operation)return;target.value=row.id;return view();});
      item.append(open);list.append(item);
    }
    projectCursor=value.nextAfter;
    return value.tasks.length?'已读取项目记录，不会自动把历史加入任务。':'此项目没有任务。';
  });
}
by('project-history-id').addEventListener('input',()=>{clearProjectHistory();controls();});
by('project-history-form').addEventListener('submit',event=>{event.preventDefault();return projectHistory(false);});
by('project-history-more').addEventListener('click',()=>projectHistory(true));
by('history-filter').addEventListener('change',()=>{clearHistory();controls();});
by('history').addEventListener('click',()=>history(false));
by('more').addEventListener('click',()=>history(true));
by('find-form').addEventListener('submit',view);
by('refresh').addEventListener('click',view);
function change(kind){
  const id=target.value.trim(),snapshot=selected;
  if(!snapshot||snapshot.id!==id||!['approve','reject','cancel'].includes(kind))return;
  const presented=approvalBindings.get(snapshot);
  if(kind!=='cancel'&&!presented)return;
  return act(async run=>{
    const current=record(await request(run,path(id)),id);
    if(snapshot!==selected||target.value.trim()!==id||run.signal.aborted)throw Error('stale task');
    if(kind==='cancel'){
      if(!terminal.has(current.state)&&current.state!=='cancel_requested')await request(run,path(id)+'/cancel','POST');
      await inspect(run,id);
      return '已重新读取任务。取消请求不等于任务已经停止。';
    }
    const confirmed=pendingApproval(current);
    if(confirmed?.id!==presented.id||confirmed?.digest!==presented.digest){
      await inspect(run,id);
      return '审批已变化，请重新核对任务。未提交决定。';
    }
    await request(run,path(id)+'/approval','POST',{approvalId:presented.id,actionDigest:presented.digest,decision:kind});
    await inspect(run,id);
    return '已提交审批决定并重新读取任务。';
  });
}
if(!approvalView)for(const kind of ['approve','reject'])by(kind).addEventListener('click',()=>change(kind));
by('cancel').addEventListener('click',()=>change('cancel'));
function startFollowing(mockOnly=false){
  const id=target.value.trim();
  if(!selected||selected.id!==id||(mockOnly&&mockExecutionTask!==id))return;
  return act(async run=>{
    executionRun=waiting=run;
    controls();
    try{
      const state=await inspect(run,id);
      if(mockOnly&&mockExecutionTask!==id)return '此节点没有 Mock 执行记录。';
      if(terminal.has(state)&&!selected.traceMore)return '任务已结束。';
      if(selected.approval==='pending')return '任务在等待审批。';
      status.textContent='正在接收实时状态…';
      await followTask(run,id,selected.cursor);
      const finalState=await inspect(run,id);
      return terminal.has(finalState)?'任务已结束。':'等待窗口已结束，可再次刷新。';
    }finally{
      if(waiting===run)waiting=undefined;
      if(executionRun===run)executionRun=undefined;
    }
  },23_000);
}
by('wait').addEventListener('click',()=>startFollowing());
by('execution-follow').addEventListener('click',()=>startFollowing(true));
`+webSettingsScript+webComposerFastTextScript+webComposerPreferenceScript+webDepthSettingsScript+webStepSettingsScript+webActionSettingsScript+webWatchdogSettingsScript+webApprovalSettingsScript+webPulseScript+webTaskTimelineScript+webSessionModelsScript+webTaskFollowScript+webTaskScheduleScript+webTaskRoutingScript+webTaskHostedScript+webWorkspaceRiskScript+webTaskSteerScript+webTaskPairingScript+webAgentCatalogScript+webThreadPreviewScript+webPlanCardScript+webTaskDetailScript;
}
