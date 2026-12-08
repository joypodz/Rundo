export const webApprovalSettingsHtml=`
<details><summary>本机 Mock 审批设置</summary>
<p>严格模式只影响自己以后新提交的 Web Mock 任务，不改已有任务，也不能关闭服务器要求的审批。</p>
<div id="web-policy-controls">
<button id="web-policy-read" type="button" disabled>读取审批设置</button>
<label for="web-policy-mode">新任务审批方式</label>
<select id="web-policy-mode" disabled><option value="inherit">沿用服务器设置</option><option value="strict">每个新任务都要审批</option></select>
<button id="web-policy-save" type="button" disabled>保存审批设置</button>
<p id="web-policy-current" aria-live="polite"></p></div></details>`;

export const webApprovalSettingsScript=String.raw`
let webPolicy,webPolicyChoice='inherit',webPolicyFeedback='';
const policyPath='/v1/mock/web-approval-setting';
const policyView=globalThis.rundoInboxView?.mountApprovalPreference?.(by('web-policy-controls'));
const policyMode=policyView?undefined:by('web-policy-mode');
const selectedPolicyMode=()=>policyView?webPolicyChoice:policyMode.value;
const validPolicyMode=mode=>mode==='inherit'||mode==='strict';
function setApprovalChoice(choice){
  webPolicyChoice=choice;
  if(policyMode)policyMode.value=choice;
}
function clearApprovalSettings(){
  webPolicy=undefined;setApprovalChoice('inherit');webPolicyFeedback='';
  approvalSettingsControls(false);
}
function approvalSettingsControls(ready){
  const mode=selectedPolicyMode(),choiceEnabled=Boolean(ready&&webPolicy),
    saveEnabled=Boolean(choiceEnabled&&validPolicyMode(mode)&&mode!==webPolicy.mode);
  if(policyView){
    policyView.render({mode,readEnabled:ready,choiceEnabled,saveEnabled,feedback:webPolicyFeedback,
      read:readApprovalPreference,change:changeApprovalPreference,save:saveApprovalPreference});
    return;
  }
  by('web-policy-read').disabled=!ready;policyMode.disabled=!choiceEnabled;
  by('web-policy-save').disabled=!saveEnabled;
  by('web-policy-current').textContent=webPolicyFeedback;
}
function changeApprovalPreference(choice){
  if(!token||operation||!webPolicy||!validPolicyMode(choice))return;
  setApprovalChoice(choice);controls();
}
function renderApprovalSetting(value){
  const entry=value?.setting;
  if(value?.mockOnly!==true||!entry||!validPolicyMode(entry.mode)||
    !Number.isSafeInteger(entry.revision)||entry.revision<0)throw Error('approval setting');
  webPolicy={mode:entry.mode,revision:entry.revision};
  setApprovalChoice(entry.mode);
  webPolicyFeedback=entry.mode==='strict'?'已保存：每个新任务都要审批。':'已保存：沿用服务器设置。';
}
function readApprovalPreference(){
  return act(async run=>{
    const cap=await request(run,'/v1/mock/capabilities');
    if(cap?.mode!=='mock-only'||cap.realProviders!==false||cap.storage!=='sqlite'||cap.driver?.id!=='preview-mock'){
      clearApprovalSettings();
      return '当前预览未提供本机审批设置。';
    }
    renderApprovalSetting(await request(run,policyPath));
    return '已读取本机审批设置。';
  });
}
function saveApprovalPreference(){
  const displayed=webPolicy,choice=selectedPolicyMode();
  if(!displayed||!validPolicyMode(choice)||choice===displayed.mode)return;
  return act(async run=>{
    try{
      renderApprovalSetting(await request(run,policyPath,'POST',{mode:choice,revision:displayed.revision}));
    }catch(error){
      if(operation===run&&!run.signal.aborted&&webPolicy===displayed&&error.status===409){
        clearApprovalSettings();webPolicyFeedback='审批设置已变化，请重新读取。';
      }
      throw error;
    }
    return '已更新审批设置，只影响以后提交的 Web Mock 任务。';
  });
}
if(policyMode){
  policyMode.addEventListener('change',()=>changeApprovalPreference(policyMode.value));
  by('web-policy-read').addEventListener('click',readApprovalPreference);
  by('web-policy-save').addEventListener('click',saveApprovalPreference);
}
`;
