/** Display metadata and profile-bound discovery. No path, executable or
 * process arguments are accepted from chat or extension data. */
export const agentReviewJs=String.raw`function agentReview(value,expected){
  if(value===undefined)return expected?null:'';
  if(!value||!(/^[a-z][a-z0-9-]{0,31}$/.test(value.id))||!/^[a-f0-9]{64}$/.test(value.revision)||
    typeof value.label!=='string'||!/^[\p{L}\p{N}][\p{L}\p{N} ._()-]{0,47}$/u.test(value.label)||
    expected&&(expected.id!==value.id||expected.revision!==value.revision))return null;
  return '指定 Agent · '+value.label+' ('+value.id+') · '+value.revision.slice(0,10);
}`;

export const chatAgentsJs=String.raw`
const agentReview=(${agentReviewJs});

let editorRole='main',quickModel=false,editorSettings;
const editableComposer=()=>Boolean(who)&&!sending&&!draft&&!pendingId&&!checking&&!receiptFault;
const editingChat=()=>editorRole==='main'&&preferences.chat;
const editorProfile=()=>editorRole==='worker'?preferences.worker||preferences.main:
  editorRole==='once'?workerProfile():preferences.main;
// A temporary continuous turn must not change the user's regular effort.
const beforeContinuous=new WeakMap();
function updateProfile(profile){
  if(!editableComposer())return;
  resetSendMode();
  if(editorRole==='once'){
    const prior=beforeContinuous.get(onceProfile);
    if(prior&&profile.effort?.value==='persistent')beforeContinuous.set(profile,prior);
    onceProfile=profile;
  }
  else{
    if(editingChat())resetDestination();
    savePreferences({[editorRole]:profile,...(editorRole==='main'?{chat:undefined}:{})});
  }
  syncComposer();syncDestination();
}
function leaveContinuous(){
  const prior=beforeContinuous.get(onceProfile);
  if(!prior)return false;
  resetSendMode();
  onceProfile=prior.role==='once'?prior.profile:undefined;
  setModelPage(prior.role,true);syncComposer();syncDestination();return true;
}
function rememberChoice(choice){
  const previous=editorProfile(),agent=previous.agent,role=editorRole;
  const keepFast=previous.fast!==undefined&&acpContract.same(choice.model,previous.model);
  if(choice.effort?.value==='persistent')editorRole='once';
  updateProfile({...(agent?{agent}:{}),...choice,...(keepFast?{fast:previous.fast}:{})});
  if(choice.effort?.value==='persistent'&&previous.effort?.value!=='persistent')
    beforeContinuous.set(onceProfile,{profile:previous,role});
  renderModelHeading();
}
function renderModelHeading(){
  const profile=editorProfile(),label=profileLabel(profile),menu=menuFor(profile);
  const chat=editingChat(),model=!chat&&selectedModel(profile,menu);
  const role=editorRole==='worker'?'新任务默认':editorRole==='once'?'仅本次任务':'主会话';
  $('executor-pill').dataset.page=quickModel?'quick':'models';
  $('executor-heading').textContent=quickModel?role+'推理程度':editorRole==='main'?'选择模型':role+' · 选择模型';
  $('quick').hidden=!quickModel;$('model-list').hidden=quickModel;
  $('executor-back').hidden=quickModel||!editableComposer()||!registry;
  if(quickModel){
    const fast=$('fast'),canSpeed=model?.current&&menu?.fast!==undefined;
    fast.disabled=!editableComposer()||!canSpeed;
    fast.setAttribute('aria-pressed',String(Boolean(!chat&&label.fast)));
    fast.title=canSpeed?(label.fast?'关闭快速模式':'快速模式会增加用量'):'当前模型不支持快速模式';
    $('quick-level').textContent=chat?'本机对话':label.effort||'默认';
    $('choose-model').querySelector('span').textContent=chat||label.model||label.name;
    $('choose-model').title=(chat?'Ollama':label.name)+' · 选择模型';
    $('effort-reset').disabled=!!chat||!editableComposer()||(!profile.effort&&profile.fast===undefined);
    $('effort-missing').hidden=!chat&&(!model?.current||menu.efforts.length>1);
    $('effort-missing').textContent=chat?(chat===chatModel?'只聊问题，点 ＋ 交办任务':'模型不可用，请重新选择'):
      menu?.efforts.length?'仅支持当前推理程度':'此模型未提供推理档位';
    $('fast-note').hidden=!!chat||!label.fast;
  }
  const worker=$('worker-model');
  worker.hidden=editorRole!=='main'||!registry;worker.disabled=!editableComposer();
  worker.querySelector('span').textContent=preferences.worker||chat?profileLabel(preferences.worker||preferences.main).text:'跟随主会话';
  $('follow-main').hidden=editorRole!=='worker';
  $('follow-main').disabled=!editableComposer();
  $('follow-main').querySelector('span').textContent=preferences.chat?'使用原默认 Agent':'跟随主会话';
  $('follow-main').setAttribute('aria-pressed',String(!preferences.worker));
  $('main-model').hidden=editorRole!=='main'||!chatModel||attachments.length>0;
  $('main-model').textContent=chatModel?'只聊问题 · '+chatModel:'';
  $('main-model').title='Ollama 仅接收问题及最近两轮模型对话，不读取任务。用 ＋ 交办给 Worker。';
  $('main-model').setAttribute('aria-pressed',String(Boolean(chat&&chat===chatModel)));
  $('main-model').disabled=!editableComposer()||readingFiles||manualDraft();
  requestPlacement();
}
async function loadProfileMenu(){
  if((quickModel&&editingChat())||!editorSettings?.acpModelSelection||!editableComposer()||!validProfile(editorProfile())||acp.loading())return;
  const profile=editorProfile(),menu=menuFor(profile);
  if(!menu||menu.expiresAt<=Date.now()||!selectedModel(profile,menu)?.current)await acp.probe();
}
function showLevels(source,model){
  quickModel=true;renderModelHeading();acp.repaint();
  if(!model.current)void loadProfileMenu();
  const focus=$('acp-efforts').querySelector('input:enabled')||$('choose-model');
  focus.focus({preventScroll:true});
}
function renderAgents(settings){
  const panel=$('agents'),directory=settings?.agentDirectory;
  panel.hidden=true;panel.replaceChildren();
  if(!directory||!Array.isArray(directory.items)||directory.items.length>7||
    typeof directory.primary!=='string'||directory.items.some(item=>!agentReview(item)))return;
  panel.hidden=false;
  const chosen=editorProfile().agent;
  const select=(item,button)=>{
    if(!editableComposer()||!$('executor-pill').open||!panel.contains(button)||button.disabled)return;
    if(!editingChat()&&button.getAttribute('aria-pressed')==='true')return;
    ++executorGeneration;
    updateProfile(item?{agent:{id:item.id,revision:item.revision}}:{});
    setModelPage(editorRole,false);panel.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
    void loadProfileMenu();
  };
  add(panel,'h3','Agent');
  const stack=add(panel,'div',undefined,'agent-options');
  const first=action(stack,directory.primary,()=>select(undefined,first),!editableComposer()||registry?.primary.available===false);
  first.setAttribute('aria-pressed',String(!editingChat()&&!chosen));
  for(const item of directory.items){
    const button=action(stack,item.label+(item.available?'':' · 不可用'),()=>select(item,button),!editableComposer()||!item.available);
    button.setAttribute('aria-pressed',String(!editingChat()&&item.id===chosen?.id&&item.revision===chosen.revision));
    button.title=item.id;
  }
}
function setModelPage(role,quick){
  editorRole=role;
  const profile=editorProfile();
  quickModel=Boolean(quick&&registry&&validProfile(profile)&&editableComposer());
  renderModelHeading();
  renderAgents(editorSettings);
  $('executor-check').hidden=editorSettings?.agentReadiness!==true;
  $('executor-check').disabled=!validProfile(profile);
  $('executor-status').textContent=!validProfile(profile)?'上次登记已失效，请重新选择。':
    editorSettings?.acpModelSelection?'':surface.executorStatus;
  acp.configure(profile,menuFor(profile));
  acp.availability(editorSettings?.acpModelSelection&&validProfile(profile));
  $('executor-pill').scrollTop=0;requestPlacement();
}
function modelBack(){
  if(!$('executor-pill').open||quickModel||!editableComposer()||!registry)return false;
  if(editorRole==='worker'){
    setModelPage('main',false);void loadProfileMenu();$('worker-model').focus();
  }else{
    if(!validProfile(editorProfile()))return false;
    quickModel=true;renderModelHeading();acp.repaint();$('choose-model').focus({preventScroll:true});
  }
  return true;
}
$('choose-model').addEventListener('click',()=>{
  quickModel=false;renderModelHeading();acp.repaint();
  $('executor-pill').scrollTop=0;
  if(editingChat())void loadProfileMenu();
  const chosen=editingChat()&&!$('main-model').hidden&&!$('main-model').disabled?$('main-model'):$('acp').querySelector('button[aria-pressed=true]:enabled');
  (chosen||$('executor-back')).focus({preventScroll:true});
  if(chosen)chosen.scrollIntoView({block:'nearest'});
});
$('executor-back').addEventListener('click',modelBack);
$('effort-reset').addEventListener('click',()=>{
  if(!editableComposer())return;
  const {effort,fast,...next}=editorProfile();
  updateProfile(next);setModelPage(editorRole,true);$('choose-model').focus();
});
$('fast').addEventListener('click',event=>{
  if(!event.isTrusted||!editableComposer()||$('fast').disabled)return;
  const profile=editorProfile(),menu=menuFor(profile),model=selectedModel(profile);
  if(!model?.current||menu?.fast===undefined)return;
  updateProfile({...profile,model:acpContract.ids(model),fast:!(profile.fast??menu.fast)});
  setModelPage(editorRole,true);
});
$('worker-model').addEventListener('click',()=>{
  if(!editableComposer())return;
  setModelPage('worker',false);void loadProfileMenu();$('follow-main').focus();
});
$('follow-main').addEventListener('click',()=>{
  if(!editableComposer())return;
  resetSendMode();savePreferences({worker:undefined});closeComposerMenu();ui();$('message').focus();
});
$('main-model').addEventListener('click',()=>{
  if(!editableComposer()||!chatModel||readingFiles||manualDraft()||editorRole!=='main')return;
  if(!registry){selectModel(true);return;}
  closeComposerMenu();forgetRoute();resetDestination();savePreferences({chat:chatModel});ui();$('message').focus();
});
`;
