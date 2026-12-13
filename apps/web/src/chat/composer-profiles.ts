/** Ordinary choices and live launch data have separate lifetimes. */
export const composerProfilesJs=String.raw`
let registry,profileConflict=false,profileKey;
let preferences={v:1,main:{},mode:'ask'},onceProfile;
const inventories=new Map();
const effortNames={none:'关闭',minimal:'最低',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最高',persistent:'持续'};
const levelName=option=>Object.hasOwn(effortNames,option.value)?effortNames[option.value]:option.name||option.value;
// Tool-free chat is a different destination. Never silently reroute a missing
// chat registration to an executable Agent, or pass task history into chat.
const mainChat=()=>!onceProfile&&!routeDraft?.manual&&!draft&&preferences.chat;
const workerProfile=()=>onceProfile||preferences.worker||preferences.main;
const registration=profile=>profile.agent?registry?.items.find(a=>a.id===profile.agent.id&&a.revision===profile.agent.revision):registry?.primary;
const profileOwner=profile=>registration(profile)?.revision||profile.agent?.revision||'default';
function menuFor(profile){
  const entry=inventories.get(profileOwner(profile));
  return !profile.model&&entry?.targeted?undefined:entry?.source;
}
function selectedModel(profile,source=menuFor(profile)){
  return source?.models.find(m=>profile.model?acpContract.same(m,profile.model):m.current);
}
const validProfile=profile=>!profileConflict&&(!registry&&!profile.agent||registration(profile)?.available===true);
const agentRequest=profile=>profile.agent?{agentChoice:{id:profile.agent.id,revision:profile.agent.revision}}:{};
function savePreferences(change){
  const projected=readComposerPreferences({...preferences,...change},acpContract);
  if(!projected)return;
  preferences=projected;
  if(profileKey)try{localStorage.setItem(profileKey,JSON.stringify(projected));}catch{}
}
function forgetPreferences(logout=false){
  if(logout&&profileKey)try{localStorage.removeItem(profileKey);}catch{}
  profileKey=registry=onceProfile=undefined;profileConflict=false;
  inventories.clear();preferences={v:1,main:{},mode:'ask'};
}
function receiveProfiles(value){
  if(!production||!who||who.fake)return;
  const primary=value?.primary;
  const valid=primary&&digest.test(value.scope)&&digest.test(primary.revision)&&
    typeof primary.label==='string'&&primary.label.length<=100&&typeof primary.available==='boolean'&&
    typeof primary.codex==='boolean'&&Array.isArray(value.items)&&value.items.length<=7&&
    value.items.every(it=>agentReview(it)&&typeof it.available==='boolean'&&(!('codex' in it)||it.codex===true));
  if(!valid||registry&&registry.scope!==value.scope){
    if(registry){profileConflict=true;resetSendMode();closeComposerMenu();}
    return;
  }
  if(!registry&&!who.sample){
    profileKey='rundo:composer:v1:'+value.scope;
    try{
      const raw=localStorage.getItem(profileKey);
      if(raw&&raw.length<4096)preferences=readComposerPreferences(JSON.parse(raw),acpContract)||preferences;
    }catch{}
  }
  registry=value;
  if(!validProfile(workerProfile()))resetSendMode();
}
function profileLabel(profile,details=false){
  const reg=registration(profile),menu=menuFor(profile);
  const label=reg?.label||profile.agent?.id||availableTarget?.label||surface.executorName;
  const active=selectedModel(profile,menu),model=active?.name||profile.model?.value;
  const level=active?.current&&menu.efforts.find(m=>profile.effort?acpContract.same(m,profile.effort):m.current)||profile.effort;
  const effort=level&&levelName(level);
  const name=[label,model].filter(Boolean).join(' · ');
  return {name,model,effort,fast:profile.fast??(active?.current&&menu.fast),
    text:[name,effort||details&&'默认'].filter(Boolean).join(' · ')};
}
function renderDestination(){
  const route=routeState(),fixed=route?.kind==='follow',profile=onceProfile||preferences.main;
  const chat=mainChat();
  const display=fixed?route.row.workerDisplay:chat?{name:'Ollama · '+chat,model:chat}:profileLabel(profile);
  const target=$('executor'),label=display?.name||'原任务';
  const changed=!fixed&&(chat?chat!==chatModel:!validProfile(profile));
  const name=$('executor-name'),visible=changed?'需要重选':label;
  if(name.textContent!==visible){
    const model=display?.model;
    if(!changed&&model&&visible.endsWith(' · '+model)){
      name.replaceChildren();add(name,'span',visible.slice(0,-model.length),'provider-label');name.append(model);
    }else name.textContent=visible;
  }
  target.classList.toggle('fast',Boolean(display?.fast));
  $('effort-name').textContent=display?.effort||'';
  $('effort-name').hidden=changed||!display?.effort;
  target.title=changed?'登记有变化，请重新选择':(fixed?'原任务 · ':onceProfile?'仅本次 · ':'主会话 · ')+(display?.text||label);
  target.setAttribute('aria-label',target.title+' · Agent、模型和推理程度');
  target.disabled=Boolean(fixed||route?.kind==='stale'||sending||checking);
  const chip=$('task-chip');
  chip.hidden=Boolean(modelMode||chat||route||!onceProfile&&!preferences.worker||onceProfile?.effort?.value==='persistent');
  const item=workerProfile();
  if(!chip.hidden){
    $('task-edit').textContent=(onceProfile?'仅本次 · ':'新任务 · ')+(validProfile(item)?profileLabel(item).text:'需要重选');
    $('task-edit').disabled=$('task-clear').disabled=!editableComposer();
    $('task-clear').hidden=!onceProfile;
  }
  $('draft-context').hidden=chip.hidden&&$('files').hidden;
}
function startSingleTask(){
  if(!editableComposer())return;
  closeComposerMenu();forgetRoute();resetSendMode();
  if(modelMode)resetDestination();
  onceProfile=workerProfile();ui();$('message').focus();
}
$('task-edit').addEventListener('click',()=>{
  if(!editableComposer())return;
  if(!onceProfile)startSingleTask();
  $('executor').click();
});
$('task-clear').addEventListener('click',()=>{
  if(!editableComposer())return;
  onceProfile=undefined;resetSendMode();ui();$('message').focus();
});
function rememberCatalog(profile,source,targeted=false){
  inventories.set(profileOwner(profile),{source,spent:false,targeted});
}
async function readInventory(session,profile,forModel,editorVersion){
  if(!validProfile(profile))throw Error('unavailable');
  const reg=registration(profile);
  const payload={...agentRequest(profile),...(reg?{forRevision:reg.revision}:{}),...(forModel?{forModel}:{})};
  const load=()=>request(session,tasks+'/acp-options',payload,15000);
  try{return await load();}catch(error){
    // An explicit selection can immediately follow discovery. Respect the
    // one-second launch limit. Only the empty catalogue request is retried.
    if(error.status!==429)throw error;
    await new Promise(resolve=>setTimeout(resolve,1050));
    if(!same(session)||!validProfile(profile))throw error;
    if(editorVersion===undefined?!sending:!activeExecutor(session,editorVersion)||profile!==editorProfile())throw error;
    return load();
  }
}
// A menu can stay visible for more than a minute. Its one-message ticket
// cannot. Re-read the exact IDs at send, and never degrade to Agent defaults.
async function workerRequest(session,profile,mode){
  if(!validProfile(profile))throw Error('registration');
  const reg=registration(profile),permission=reg?.codex?mode:undefined;
  if(mode==='full'&&!permission)throw Error('access');
  const payload=agentRequest(profile);
  if(!profile.model)return permission?{...payload,acpPreset:{permission,revision:reg.revision}}:payload;
  const key=profileOwner(profile);
  let record=inventories.get(key);
  const targeted=Boolean(profile.effort||profile.fast!==undefined);
  if(!record||record.spent||record.source.expiresAt<=Date.now()+1500||
    targeted&&!selectedModel(profile,record.source)?.current){
    const source=acpContract.catalog(await readInventory(session,profile,targeted?profile.model:undefined));
    if(!source||!same(session)||!validProfile(profile)||profileOwner(profile)!==key||
       source.expiresAt<=Date.now()||reg&&source.agentLabel!==reg.label)throw Error('inventory');
    rememberCatalog(profile,source,targeted);record=inventories.get(key);
  }
  const source=record.source,model=source.models.find(item=>profile.model?acpContract.same(item,profile.model):item.current);
  if(!model||profile.effort&&(!acpContract.same(source.effortModel,model)||
    !source.efforts.some(item=>acpContract.same(item,profile.effort)))||
    profile.fast!==undefined&&(!model.current||source.fast===undefined||!permission)||
    permission&&!source.permissions?.includes(permission))throw Error('unavailable');
  record.spent=true;
  return {...payload,acpChoice:{catalogId:source.catalogId,model:acpContract.ids(model),
    ...(profile.effort?{effort:acpContract.ids(profile.effort)}:{}),...(permission?{permission}:{}),
    ...(profile.fast===undefined?{}:{fast:profile.fast})}};
}
function finishComposer(){
  lastEdit=undefined;preparedDraft=false;
  if(onceProfile||fullIntent)resetSendMode();
  onceProfile=undefined;clearAttachments();closeCapsules();clearExecutor();
}
`;
