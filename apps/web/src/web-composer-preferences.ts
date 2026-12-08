export const webComposerPreferenceHtml=`
<section id="settings-composer-default" hidden aria-labelledby="composer-pref-heading">
<h4 id="composer-pref-heading">新草稿的默认方式</h4>
<p>只为没有内容的新草稿预选提交方式。不会提交任务，不会更改已有草稿或任务。</p>
<div id="composer-default-controls">
<button id="composer-default-read" type="button" disabled>读取默认方式</button>
<label for="composer-default-mode">提交方式</label>
<select id="composer-default-mode" disabled>
<option value="manual">普通 Mock</option><option value="direct">直连 Mock</option>
<option value="plan" id="composer-default-plan-option">智能分派草案</option>
</select>
<button id="composer-default-save" type="button" disabled>保存默认方式</button>
<p id="composer-default-current" aria-live="polite"></p>
</div>
</section>`;

export const webComposerPreferenceScript=String.raw`
const composeDefaultPath='/v1/mock/web-composer-default';
const composeModes=['manual','direct','plan'];
const composeDefaultView=globalThis.rundoInboxView?.mountComposerPreference?.(by('composer-default-controls'));
const composeModeSelect=composeDefaultView?undefined:by('composer-default-mode');
let composePreference,composeDefaultLoader,composeModeTouched=false,composeModeChoice='manual',composeDefaultFeedback='';
const chosenComposerDefault=()=>composeDefaultView?composeModeChoice:composeModeSelect.value;
function setComposerDefaultChoice(mode){
  composeModeChoice=mode;
  if(composeModeSelect)composeModeSelect.value=mode;
}
function clearComposerDefault(){
  composeDefaultLoader?.abort();composeDefaultLoader=undefined;composePreference=undefined;composeModeTouched=false;
  setComposerDefaultChoice('manual');composeDefaultFeedback='';
  composerPreferenceControls(false);
}
function composerPreferenceControls(ready){
  const mode=chosenComposerDefault();
  const choiceEnabled=Boolean(ready&&composePreference);
  const planAllowed=composePreference?.planAvailable===true;
  const saveEnabled=Boolean(choiceEnabled&&composeModes.includes(mode)&&
    mode!==composePreference.setting.mode&&(mode!=='plan'||planAllowed));
  if(composeDefaultView){
    composeDefaultView.render({mode,readEnabled:ready,choiceEnabled,planAllowed,saveEnabled,
      feedback:composeDefaultFeedback,read:readComposerPreference,change:changeComposerPreference,save:saveComposerPreference});
    return;
  }
  by('composer-default-read').disabled=!ready;
  composeModeSelect.disabled=!choiceEnabled;
  by('composer-default-plan-option').disabled=!planAllowed;
  by('composer-default-save').disabled=!saveEnabled;
  by('composer-default-current').textContent=composeDefaultFeedback;
}
function changeComposerPreference(mode){
  if(operation||!token||!composePreference||!composeModes.includes(mode)||(mode==='plan'&&!composePreference.planAvailable))return;
  setComposerDefaultChoice(mode);controls();
}
function mayApplyComposerDefault(){
  return !draft&&!prompt.value.trim()&&!by('web-project').value.trim()&&!agentMention&&projectArtifacts.size===0;
}
function applyComposerDefault(){
  if(composePreference&&!composeModeTouched&&mayApplyComposerDefault())by('web-mode').value=composePreference.effectiveMode;
}
function decodeComposerDefault(value){
  if(value?.mockOnly!==true||!composeModes.includes(value.setting?.mode)||!Number.isSafeInteger(value.setting.revision)||
    value.setting.revision<0||typeof value.planAvailable!=='boolean'||
    value.effectiveMode!==(value.setting.mode==='plan'&&!value.planAvailable?'manual':value.setting.mode))throw Error('default');
  return value;
}
function renderComposerDefault(value){
  composePreference=decodeComposerDefault(value);
  setComposerDefaultChoice(value.setting.mode);
  const labels={manual:'普通 Mock',direct:'直连 Mock',plan:'智能分派草案'};
  composeDefaultFeedback='已保存：'+labels[value.setting.mode]+
    (value.setting.mode!==value.effectiveMode?'。当前实例未启用分派，空白草稿会预选普通 Mock。':'。');
}
async function loadComposerDefault(credential){
  composeDefaultLoader?.abort();
  const loader=new AbortController();composeDefaultLoader=loader;
  try{
    const response=await fetch(composeDefaultPath,{method:'GET',headers:{authorization:'Bearer '+credential},
      redirect:'error',cache:'no-store',credentials:'omit',signal:loader.signal});
    if(!response.ok)return;
    const result=await response.json();
    if(composeDefaultLoader!==loader||loader.signal.aborted||token!==credential)return;
    renderComposerDefault(result);
    if(!operation)applyComposerDefault();
    controls();
  }catch{}finally{if(composeDefaultLoader===loader)composeDefaultLoader=undefined;}
}
function readComposerPreference(){
  return act(async run=>{
    composeDefaultLoader?.abort();composeDefaultLoader=undefined;
    renderComposerDefault(await request(run,composeDefaultPath));
    return '已读取新草稿的默认方式。';
  });
}
function saveComposerPreference(){
  const current=composePreference,mode=chosenComposerDefault();
  if(!current||!composeModes.includes(mode)||mode===current.setting.mode||(mode==='plan'&&!current.planAvailable))return;
  return act(async run=>{
    composeDefaultLoader?.abort();composeDefaultLoader=undefined;
    renderComposerDefault(await request(run,composeDefaultPath,'POST',{mode,revision:current.setting.revision}));
    if(mayApplyComposerDefault()){composeModeTouched=false;applyComposerDefault();return '已保存并应用到当前空白草稿。';}
    return '已保存新草稿的默认方式，当前草稿未改动。';
  });
}
if(composeModeSelect){
  composeModeSelect.addEventListener('change',()=>changeComposerPreference(composeModeSelect.value));
  by('composer-default-read').addEventListener('click',readComposerPreference);
  by('composer-default-save').addEventListener('click',saveComposerPreference);
}
`;
