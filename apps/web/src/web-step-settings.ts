export const webStepSettingsHtml=`
<section id="settings-steps" hidden aria-labelledby="settings-steps-heading">
<h4 id="settings-steps-heading">新智能分派草案可用的 Mock 模板</h4>
<p>至少保留一项。只影响今后的草案，不会变更或执行已建立的草案。</p>
<div id="step-pool-controls">
<button type="button" id="step-pool-read" disabled>读取模板设置</button>
<div><label><input id="step-pool-inspect" type="checkbox" disabled>检查任务输入</label></div>
<div><label><input id="step-pool-prepare" type="checkbox" disabled>生成模拟结果</label></div>
<div><label><input id="step-pool-check" type="checkbox" disabled>复核模拟结果</label></div>
<button type="button" id="step-pool-save" disabled>保存模板设置</button>
<p id="step-pool-current" aria-live="polite"></p>
</div></section>`;

export const webStepSettingsScript=String.raw`
const webStepPath='/v1/mock/web-step-setting',webStepIds=['inspect','prepare','check'];
const stepPoolView=globalThis.rundoInboxView?.mountTemplatePreference?.(by('step-pool-controls'));
let webStepSetting,stepPoolChoice=[],stepPoolFeedback='';
const selectedStepPool=()=>stepPoolView?stepPoolChoice:webStepIds.filter(id=>by('step-pool-'+id).checked);
function setStepPoolChoice(values){
  stepPoolChoice=webStepIds.filter(id=>values.includes(id));
  if(!stepPoolView)for(const id of webStepIds)by('step-pool-'+id).checked=stepPoolChoice.includes(id);
}
function clearWebSteps(){
  webStepSetting=undefined;stepPoolFeedback='';setStepPoolChoice([]);stepPoolControls(false);
}
function stepPoolControls(ready){
  const choice=selectedStepPool(),choiceEnabled=Boolean(ready&&webStepSetting);
  const saveEnabled=Boolean(choiceEnabled&&choice.length&&choice.join()!==webStepSetting.allowed.join());
  if(stepPoolView){
    stepPoolView.render({selected:choice,readEnabled:ready,choiceEnabled,saveEnabled,feedback:stepPoolFeedback,
      read:readStepPreference,change:changeStepPreference,save:saveStepPreference});
    return;
  }
  by('step-pool-read').disabled=!ready;
  for(const id of webStepIds)by('step-pool-'+id).disabled=!choiceEnabled;
  by('step-pool-save').disabled=!saveEnabled;by('step-pool-current').textContent=stepPoolFeedback;
}
function renderWebSteps(response){
  const row=response?.setting,allowed=row?.allowed;
  if(response?.mockOnly!==true||!Array.isArray(allowed)||allowed.length<1||allowed.length>3||
    new Set(allowed).size!==allowed.length||!allowed.every(id=>webStepIds.includes(id))||
    !Number.isSafeInteger(row.revision)||row.revision<0)throw Error('steps');
  webStepSetting={allowed:webStepIds.filter(id=>allowed.includes(id)),revision:row.revision};
  setStepPoolChoice(webStepSetting.allowed);
  stepPoolFeedback='新草案可用 '+allowed.length+' 个 Mock 模板。';
}
function changeStepPreference(id,checked){
  if(!token||operation||!webStepSetting||!webStepIds.includes(id)||typeof checked!=='boolean')return;
  const selected=new Set(selectedStepPool());
  if(checked)selected.add(id);else selected.delete(id);
  setStepPoolChoice([...selected]);controls();
}
function readStepPreference(){
  return act(async run=>{renderWebSteps(await request(run,webStepPath));return '已读取新草案的 Mock 模板设置。';});
}
function saveStepPreference(){
  const current=webStepSetting,allowed=selectedStepPool();
  if(!current||!allowed.length||allowed.join()===current.allowed.join())return;
  return act(async run=>{
    try{renderWebSteps(await request(run,webStepPath,'POST',{allowed,revision:current.revision}));}
    catch(error){
      if(operation===run&&!run.signal.aborted&&webStepSetting===current&&error.status===409){
        clearWebSteps();stepPoolFeedback='模板设置已变化，请重新读取。';
      }
      throw error;
    }
    return '已保存 Mock 模板，只影响新建草案。';
  });
}
if(!stepPoolView){
  for(const id of webStepIds)by('step-pool-'+id).addEventListener('change',()=>changeStepPreference(id,by('step-pool-'+id).checked));
  by('step-pool-read').addEventListener('click',readStepPreference);
  by('step-pool-save').addEventListener('click',saveStepPreference);
}
`;
