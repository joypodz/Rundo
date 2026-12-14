/** A preview only. The server composes and checks the exact first turn again
 * inside the receipt transaction, after replay detection. */
export const chatComposerJs=String.raw`
// A message can be answered locally, become a pending request, or go to
// an explicitly enabled tool-free model. None of these paths approves work.
let modelMode=false,bareQuote;
const replyQuote=text=>'引用的回复（仅供参考）\n> '+text.replace(/\r\n?|\n|\u2028|\u2029/g,'\n> ');
function quoteReply(row){
  const input=$('message');
  if(!who||selected!==row.id||!row.inlineReply||!row.readComplete||row.incomplete||row.cursorGap||
    !row.output||!visibleWholeReply(row)||receiptFault)return;
  if(modelMode){showStatus('请先退出模型聊天，再引用回复。');return;}
  if(!canFill()){showStatus('已保留当前草稿。清空输入框并核对上次提交后再引用。');input.focus();return;}
  const quote=replyQuote(row.output);
  if(encoder.encode(quote).length>=(currentBudget?.remaining??12000)){
    showStatus('整条回复放不下。请选取需要的部分再粘贴，原文没有截短。');return;
  }
  const pinned=stickToEnd();
  markPreparedDraft();input.value='\n\n'+quote;bareQuote=input.value.trim();
  syncComposer();input.focus();input.setSelectionRange(0,0);input.scrollTop=0;
  showStatus('已引用到草稿。在开头写下新问题，发送前可以编辑全部内容。',{id:row.id,kind:'quote'});
  if(pinned)anchorEnd();
}
function navigateDestination(){
  // Looking at a task does not end the main topic or move a pending answer
  // into the task. Temporary model mode still exits when its scope changes.
  if(!modelMode&&chatModel&&preferences.chat===chatModel)resetSendMode();
  else resetDestination();
}
function resetDestination(){
  resetSendMode();modelMode=false;modelHistory=[];
  if(modelTurn){
    const {talk}=modelTurn;
    modelTurn.abort();modelTurn=undefined;
    talk.answer='已停止等待回答。';talk.reusable=talk.question;talk.pending=false;
    if(who&&talks.includes(talk))paint();
  }
}
function nextSend(text){
  if(readingFiles)return {kind:'blocked'};
  const lookup=text&&!draft&&!modelMode?localLookup(text,viewingTask?undefined:topic):undefined;
  const chat=!lookup&&mainChat();
  if(attachments.length&&(lookup||chat))return {kind:'blocked'};
  return planChatSend(text,{
    connected:Boolean(who),sending,draft:draft?.text,bareQuote,modelMode:Boolean(modelMode||chat),
    hasModel:Boolean(!modelTurn&&chatModel&&(!chat||chat===chatModel)),pending:Boolean(pendingId),checking,receiptFault,lookup
  });
}
function selectModel(enabled){
  if(!who||sending||draft||checking||pendingId||!surface.modelChat||!chatModel)return;
  if(enabled&&(attachments.length||readingFiles)){showStatus('请先移除资料，模型聊天只接收问题。');return;}
  closeCapsules();
  if(enabled){resetSendMode();onceProfile=undefined;forgetRoute();modelMode=true;}
  else{resetDestination();if(preferences.chat)savePreferences({chat:undefined});}
  ui();$('message').focus();
}
if(surface.modelChat){
  $('model-mode').addEventListener('click',()=>selectModel(!modelMode&&!mainChat()));
  $('model-leave').addEventListener('click',()=>selectModel(false));
}
function syncDestination(){
  $('destination').hidden=!who;
  const chat=Boolean(modelMode||mainChat());
  if(surface.modelChat){
    const toggle=$('model-mode');
    toggle.hidden=!chatModel;
    toggle.disabled=$('model-leave').disabled=sending||Boolean(draft||pendingId||checking);
    toggle.setAttribute('aria-pressed',String(chat));
    toggle.textContent=chat?'退出模型聊天':'使用模型聊天 · '+(chatModel||'');
  }
  $('model-notice').hidden=!modelMode;
  $('model-scope').textContent=modelMode?'Ollama · '+chatModel+' · 127.0.0.1:11434。只发送问题和最近两轮模型对话，不发送任务信息。':'';
  const target=viewingTask?'新消息发到主会话':'';
  $('target').hidden=modelMode||!target;
  $('target').textContent=modelMode?'':target;
  renderDestination();
  const plan=nextSend($('message').value.trim());
  const direct=canDirect()&&!chat&&plan.kind==='request',toModel=chat&&plan.kind!=='local';
  const route=routeState();
  const action=draft&&!sending?'重试委派':toModel?'发送给模型':route?
    (route.kind==='follow'?'提交补充待核对':route.kind==='quote'?'预览引用':'选择任务'):direct?'发送并批准':'发送消息';
  const hint=modelTurn&&toModel?'上一问还在回答，可以先写下一条。':draft?'上次提交结果待核对。重试只会核对同一条消息。':route?'Enter '+action+' · 不会直接启动':toModel?
    'Enter 发送给模型 · Shift + Enter 换行':direct?'Enter 发送并批准 · Shift + Enter 换行':'Enter 发送给 Rundo · Shift + Enter 换行 · 新任务需要批准';
  const send=$('send');
  send.setAttribute('aria-label',action);
  send.title=action+' · '+hint;
  send.classList.toggle('retry',Boolean(draft&&!sending));
  if($('enter-hint').textContent!==hint)$('enter-hint').textContent=hint;
}
const encoder=new TextEncoder();
let currentBudget;
function budgetShape(value){
  return value?.limit===12000&&['global','project'].every(k=>Number.isInteger(value[k])&&value[k]>=0&&value[k]<=4)&&
    Number.isSafeInteger(value.reserved)&&value.reserved>=0&&value.remaining===Math.max(0,value.limit-value.reserved);
}
// Stop is a separate, non-submit button. An empty Enter, typing a new
// instruction, or a stale click from a different task can never cancel work.
let stopSubject,pressedStop;
function syncStopSlot(active,text){
  const enabled=who&&active?.loaded&&!active.gate&&!active.stopping&&
    (active.state==='running'||active.state==='submitting'||active.state==='queued'&&active.startApproved)&&
    !text&&!routeState()&&!modelMode&&!draft&&!sending&&!checking&&!pendingId;
  stopSubject=enabled?active:undefined;
  const button=$('stop');
  if(button.hidden===Boolean(enabled)){
    button.hidden=!enabled;$('send').hidden=Boolean(enabled);
    $('run').classList.toggle('composer-stop',Boolean(enabled));
  }
  if(button.disabled!==Boolean(active?.acting))button.disabled=Boolean(active?.acting);
}
$('stop').addEventListener('pointerdown',()=>{pressedStop=stopSubject;});
$('stop').addEventListener('click',event=>{
  const row=stopSubject;
  if(!event.isTrusted||event.detail>1||event.detail===1&&pressedStop!==row||!row||
    row!==rows.get(selected)||row.acting||$('stop').hidden||$('message').value.trim())return;
  void cancel(row);
});
function syncComposer(){
  const hint=$('budget'),info=$('rule-scope'),budget=currentBudget;
  const input=$('message'),text=input.value.trim();
  if(!text){bareQuote=undefined;preparedDraft=false;}
  const plan=nextSend(text),model=Boolean(modelMode||mainChat())&&plan.kind!=='local',agent=!model&&plan.kind!=='local';
  const route=syncRoute(text,plan),follow=route?.kind==='follow';
  syncSendMode();
  const hasRules=Boolean(agent&&!follow&&budget&&(budget.global||budget.project));
  const remaining=model?4096:follow?3000:agent?(budget?.remaining??12000):12000;
  const active=selected&&rows.get(selected);
  syncStopSlot(active,text);
  syncSupplementAction(active,plan);
  const placeholder=modelTurn&&model?'还在回答，可以先写下一条…':mainChat()?'问本机模型，点 ＋ 交办任务…':model?'发送给模型…':viewingTask?'发到主会话…':follow?'补充说明…':active&&runningStates.has(active.state)&&!active.gate?'发送新任务…':'发送消息…';
  if(input.placeholder!==placeholder)input.placeholder=placeholder;
  const disabled=plan.kind==='blocked';
  if($('send').disabled!==disabled)$('send').disabled=disabled;
  // One UTF-16 unit needs at most three UTF-8 bytes. Avoid allocating
  // an encoded copy when a short draft cannot reach the meter threshold.
  const bytes=hasRules||attachments.length||text.length*3>=remaining*.8?encoder.encode(text+attachmentText()).byteLength:0;
  const excess=bytes-remaining;
  const blockedLookup=attachments.length&&text&&!draft&&localLookup(text,viewingTask?undefined:topic);
  const note=blockedLookup?'本地问答不使用附件。请先移除资料，或写明要交办的任务。':hasRules?'首轮会附上 '+budget.global+' 条全局规则、'+budget.project+' 条项目规则，共 '+budget.reserved+
    ' 字节。可在工作台管理，批准前可核对完整内容。':'';
  info.hidden=!note;
  if(info.textContent!==note)info.textContent=note;
  const visible=Boolean(who)&&(hasRules||attachments.length||bytes>=remaining*.8);
  if(hint.hidden===visible)hint.hidden=!visible;
  hint.classList.toggle('excess',excess>0);
  const line=visible?(model?'模型问题':hasRules?'委派 · 已计入 '+(budget.global+budget.project)+' 条规则':'输入')+
    ' · '+bytes+' / '+remaining+' 字节'+(excess>0?'，超出 '+excess+' 字节':''):'';
  if(hint.textContent!==line)hint.textContent=line;
  if(syncComposer.route!==route?.kind){syncComposer.route=route?.kind;syncDestination();}
}
$('message').addEventListener('input',()=>{syncComposer();if(directTarget||mainChat())syncDestination();});
`;
