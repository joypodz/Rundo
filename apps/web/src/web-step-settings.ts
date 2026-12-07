export const webStepSettingsHtml=`
<section id="settings-steps" hidden aria-labelledby="settings-steps-heading">
<h4 id="settings-steps-heading">新智能分派草案可用的 Mock 模板</h4>
<p>至少保留一项。只影响今后的草案，不会变更或执行已建立的草案。</p>
<button type="button" id="step-pool-read" disabled>读取模板设置</button>
<div><label><input id="step-pool-inspect" type="checkbox" disabled>检查任务输入</label></div>
<div><label><input id="step-pool-prepare" type="checkbox" disabled>生成模拟结果</label></div>
<div><label><input id="step-pool-check" type="checkbox" disabled>复核模拟结果</label></div>
<button type="button" id="step-pool-save" disabled>保存模板设置</button>
<p id="step-pool-current" aria-live="polite"></p>
</section>`;

export const webStepSettingsScript=String.raw`
const webStepPath='/v1/mock/web-step-setting',webStepIds=['inspect','prepare','check'];
let webStepSetting;
const selectedStepPool=()=>webStepIds.filter(id=>by('step-pool-'+id).checked);
function clearWebSteps(){
  webStepSetting=undefined;by('step-pool-current').textContent='';
  for(const id of webStepIds)by('step-pool-'+id).checked=false;
}
function stepPoolControls(ready){
  by('step-pool-read').disabled=!ready;
  for(const id of webStepIds)by('step-pool-'+id).disabled=!(ready&&webStepSetting);
  const choice=selectedStepPool();
  by('step-pool-save').disabled=!(ready&&webStepSetting&&choice.length&&choice.join()!==webStepSetting.allowed.join());
}
function renderWebSteps(response){
  const row=response?.setting,allowed=row?.allowed;
  if(response?.mockOnly!==true||!Array.isArray(allowed)||allowed.length<1||allowed.length>3||
    new Set(allowed).size!==allowed.length||!allowed.every(id=>webStepIds.includes(id))||
    !Number.isSafeInteger(row.revision)||row.revision<0)throw Error('steps');
  webStepSetting={allowed:webStepIds.filter(id=>allowed.includes(id)),revision:row.revision};
  for(const id of webStepIds)by('step-pool-'+id).checked=allowed.includes(id);
  by('step-pool-current').textContent='新草案可用 '+allowed.length+' 个 Mock 模板。';
}
for(const id of webStepIds)by('step-pool-'+id).addEventListener('change',controls);
by('step-pool-read').addEventListener('click',()=>act(async run=>{
  renderWebSteps(await request(run,webStepPath));return '已读取新草案的 Mock 模板设置。';
}));
by('step-pool-save').addEventListener('click',()=>{
  const current=webStepSetting,allowed=selectedStepPool();
  if(!current||!allowed.length||allowed.join()===current.allowed.join())return;
  return act(async run=>{
    renderWebSteps(await request(run,webStepPath,'POST',{allowed,revision:current.revision}));
    return '已保存 Mock 模板，只影响新建草案。';
  });
});
`;
