export const webApprovalSettingsHtml=`
<details><summary>本机 Mock 审批设置</summary>
<p>严格模式只影响自己以后新提交的 Web Mock 任务，不改已有任务，也不能关闭服务器要求的审批。</p>
<button id="web-policy-read" disabled>读取审批设置</button>
<label for="web-policy-mode">新任务审批方式</label>
<select id="web-policy-mode" disabled><option value="inherit">沿用服务器设置</option><option value="strict">每个新任务都要审批</option></select>
<button id="web-policy-save" disabled>保存审批设置</button>
<p id="web-policy-current"></p></details>`;

export const webApprovalSettingsScript=String.raw`
let webPolicy;
const policyPath='/v1/mock/web-approval-setting',policyMode=by('web-policy-mode');
function clearApprovalSettings(){
  webPolicy=undefined;policyMode.value='inherit';by('web-policy-current').textContent='';
}
function approvalSettingsControls(ready){
  by('web-policy-read').disabled=!ready;policyMode.disabled=!(ready&&webPolicy);
  by('web-policy-save').disabled=!(ready&&webPolicy&&policyMode.value!==webPolicy.mode);
}
function renderApprovalSetting(value){
  const entry=value?.setting;
  if(value?.mockOnly!==true||!entry||!['inherit','strict'].includes(entry.mode)||
    !Number.isSafeInteger(entry.revision)||entry.revision<0)throw Error('approval setting');
  webPolicy={mode:entry.mode,revision:entry.revision};
  policyMode.value=entry.mode;
  by('web-policy-current').textContent=entry.mode==='strict'?'已保存：每个新任务都要审批。':'已保存：沿用服务器设置。';
}
by('web-policy-read').addEventListener('click',()=>act(async run=>{
  const cap=await request(run,'/v1/mock/capabilities');
  if(cap?.mode!=='mock-only'||cap.realProviders!==false||cap.storage!=='sqlite'||cap.driver?.id!=='preview-mock')
    return '当前预览未提供本机审批设置。';
  renderApprovalSetting(await request(run,policyPath));
  return '已读取本机审批设置。';
}));
policyMode.addEventListener('change',controls);
by('web-policy-save').addEventListener('click',()=>{
  const displayed=webPolicy,choice=policyMode.value;
  if(!displayed||!['inherit','strict'].includes(choice)||choice===displayed.mode)return;
  return act(async run=>{
    renderApprovalSetting(await request(run,policyPath,'POST',{mode:choice,revision:displayed.revision}));
    return '已更新审批设置，只影响以后提交的 Web Mock 任务。';
  });
});
`;
