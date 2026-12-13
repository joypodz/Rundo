/** The saved mode is a preference only. Direct launch is scoped to a live
 * user choice, an unchanged registration, a trusted edit and one receipt. */
export const sendReviewJs=String.raw`
let availableTarget,directTarget,directProfile,modeSheetTarget,fullIntent,preparedDraft=false,lastEdit,sendGesture;
const modes=$('permissions');
const permissionName={ask:'请求审批',auto:'帮我审批',full:'完全访问'};
function resetSendMode(){
  directTarget=directProfile=modeSheetTarget=fullIntent=sendGesture=undefined;
  if(modes.open)closeComposerMenu();
}
function markPreparedDraft(){
  lastEdit=undefined;preparedDraft=true;resetSendMode();
  if(mainChat()){onceProfile=workerProfile();syncDestination();}
}
function acceptSendTarget(target){
  const next=production&&target&&uuid.test(target.id)&&typeof target.label==='string'&&
    /^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,47}$/u.test(target.label)&&typeof target.workspace==='string'&&
    /^[\w][\w.-]{0,63}$/.test(target.workspace)?target:undefined;
  if(next?.id!==availableTarget?.id||next?.workspace!==availableTarget?.workspace||next?.label!==availableTarget?.label){
    resetSendMode();availableTarget=next;
  }
}
function manualDraft(){
  return Boolean(preparedDraft||bareQuote||attachments.length);
}
const profileSignature=profile=>JSON.stringify([profileOwner(profile),profile]);
function canDirect(){
  return Boolean(availableTarget&&directTarget===availableTarget&&directProfile===profileSignature(workerProfile())&&
    preferences.mode==='auto'&&!fullIntent&&!manualDraft()&&!viewingTask&&!routeState()&&validProfile(workerProfile()));
}
function requestedMode(){
  const route=routeState();
  if(route?.kind==='follow')return route.row.workerMode||'ask';
  if(fullIntent===profileSignature(workerProfile()))return 'full';
  return preferences.mode;
}
function syncSendMode(){
  const control=$('mode'),route=routeState();
  const possible=Boolean(who&&!receiptFault&&!modelMode&&!mainChat());
  if(!possible||directTarget&&!availableTarget)resetSendMode();
  const mode=requestedMode(),title=permissionName[mode];
  control.hidden=!possible;
  control.disabled=Boolean(sending||draft||checking||pendingId||route);
  if(control.dataset.mode!==mode){
    control.dataset.mode=mode;control.querySelector('span').textContent=title;
    control.setAttribute('aria-label','审批方式 · '+title);
    $('permission-name').textContent=title;
    const old=$('permission-pill').querySelector('summary');
    old.querySelector('span').textContent=title;old.title='权限 · '+title;old.setAttribute('aria-label',old.title);
  }
  control.title=route?'沿用原任务的审批方式':mode==='full'?'完全访问 · 仅本次，启动前需单独确认':
    canDirect()?'帮我审批 · 发送本条原文并批准启动':'审批方式 · '+title+' · 启动前确认';
  $('policy').textContent=control.title;
}
function openSendModes(){
  if(modes.open){closeComposerMenu(true);return;}
  if(!who||modelMode||mainChat()||receiptFault||$('mode').disabled)return;
  const profile=workerProfile(),reg=registration(profile),codex=reg?.codex,menu=menuFor(profile);
  const current=requestedMode(),active=Boolean(validProfile(profile)&&production&&!who.fake&&(!who.sample||availableTarget&&!manualDraft()));
  modeSheetTarget={target:availableTarget,signature:profileSignature(profile),session:who};
  $('mode-more').setAttribute('aria-expanded','false');$('permissions-details').hidden=true;
  $('permissions-scope').textContent=[profileLabel(profile).text,availableTarget?.workspace].filter(Boolean).join(' · ');
  $('permissions-risk').textContent=codex?'Codex 在工作区内可写。仅对本机登记且能核对的操作提供审批。':
    '此 Agent 由 Rundo 核对启动，运行中的读写和网络权限由执行端管理。';
  $('ask-copy').textContent=codex?'启动前确认，工作区外写入和联网需申请':'执行任务前，先让我确认完整内容';
  $('auto-copy').textContent=codex?'核对后启动，交由 Codex 审查风险操作':
    availableTarget?'仅核对启动，原文和目标一致时自动批准':'当前执行端需要人工确认启动';
  const choices={ask:$('confirm-first'),auto:$('approve-on-send'),full:$('full-access')};
  const supported=choice=>!menu?.permissions||menu.permissions.includes(choice);
  choices.ask.disabled=Boolean(codex&&!supported('ask')&&current==='ask');
  choices.auto.disabled=!active||!(codex?supported('auto'):availableTarget);
  choices.full.disabled=!active||!codex||!supported('full');
  $('full-copy').textContent=choices.full.disabled?'此执行端不支持完全访问':'完全访问权限 · 本次可读写项目外文件并联网';
  for(const [value,button] of Object.entries(choices))button.setAttribute('aria-pressed',String(value===current));
  showComposerMenu($('mode'),modes,'start',choices[current].disabled?$('mode-more'):choices[current]);
}
$('mode').addEventListener('click',openSendModes);
$('mode-more').addEventListener('click',()=>{
  const note=$('permissions-details');
  note.hidden=!note.hidden;$('mode-more').setAttribute('aria-expanded',String(!note.hidden));requestPlacement();
});
for(const [name,mode] of [['confirm-first','ask'],['approve-on-send','auto'],['full-access','full']]){
  $(name).addEventListener('click',event=>{
    const sheet=modeSheetTarget;
    if(!event.isTrusted||!modes.open||$(name).disabled||!sheet||who!==sheet.session||!editableComposer()||
      sheet.target!==availableTarget||profileSignature(workerProfile())!==sheet.signature||modelMode||$('mode').disabled)return;
    resetSendMode();
    if(mode==='full')fullIntent=sheet.signature;
    else{
      savePreferences({mode});
      if(mode==='auto'&&sheet.target){directTarget=sheet.target;directProfile=sheet.signature;}
    }
    ui();$('message').focus();
  });
}
window.addEventListener('pagehide',()=>{closeComposerMenu();resetSendMode();syncSendMode();});
$('message').addEventListener('input',event=>{
  lastEdit=event.isTrusted?$('message').value:undefined;
  if(!$('message').value)preparedDraft=false;
});
function submitGesture(event){
  const text=$('message').value,profile=workerProfile();
  if(event.isTrusted&&canDirect()&&lastEdit===text&&!draft&&!sending&&!pendingId&&!checking&&!receiptFault)
    sendGesture={session:who,target:directTarget,text:text.trim(),ticket:focusTicket,profile:profileSignature(profile),
      revision:registration(profile)?.revision};
  try{$('form').requestSubmit($('send'));}finally{sendGesture=undefined;}
}
$('send').addEventListener('click',event=>{
  if(event.isTrusted){event.preventDefault();submitGesture(event);}
});
function sameSelection(wire,actual,revision){
  if(!wire)return !actual;
  const pin=acpContract.selection(actual);
  return !!pin&&(!revision||revision===pin.configurationRevision)&&pin.permission===wire.permission&&pin.fast===wire.fast&&
    (!pin.model&&!wire.model||acpContract.same(pin.model,wire.model))&&(!pin.effort&&!wire.effort||acpContract.same(pin.effort,wire.effort));
}
function matchesReceipt(gesture,submission,result,task){
  const a=task.approval;
  return gesture&&same(gesture.session)&&gesture.ticket===focusTicket&&directTarget===gesture.target&&
    canDirect()&&gesture.profile===profileSignature(workerProfile())&&!receiptFault&&!document.hidden&&
    gesture.text===submission.text&&draft===submission&&!$('message').value&&$('outgoing-text').textContent===submission.text&&
    agentReview(task.agentTarget,submission.agentChoice)!==null&&!!task.agentTarget===!!submission.agentChoice&&
    sameSelection(submission.acpChoice||submission.acpPreset,task.acpSelection,gesture.revision)&&result.duplicate===false&&
    result.sendReview?.messageId===submission.messageId&&result.sendReview?.scope===gesture.target.id&&
    result.sendReview?.revision===gesture.revision&&task.driverId==='local-acp'&&task.state==='queued'&&!task.cancellationRequested&&
    a?.state==='pending'&&uuid.test(a.id)&&digest.test(a.actionDigest)&&a.expiresAt>Date.now();
}
function outgoing(text,phase){
  $('outgoing-text').textContent=text;$('outgoing-phase').textContent=phase;
  $('outgoing').hidden=!text;$('form').setAttribute('aria-busy',String(Boolean(text)));
  if(text){$('welcome').hidden=true;syncShell();anchorEnd();}
}
`;
