export const webWatchdogSettingsHtml=`
<section id="settings-watchdog" hidden aria-labelledby="settings-watchdog-heading">
<h4 id="settings-watchdog-heading">Mock 连续错误保护</h4>
<p>默认关闭。开启后，仅新建的 Web Mock 任务树生效。已知执行连续三次查询失败时请求停止，仍需要执行端确认；没有收到接单回执时继续核对原请求。</p>
<div id="watchdog-controls">
<button type="button" id="watchdog-read" disabled>读取保护设置</button>
<label><input type="checkbox" id="watchdog-value" disabled>连续三次查询失败时请求停止已知 Mock 执行</label>
<button type="button" id="watchdog-save" disabled>保存保护设置</button>
<p id="watchdog-current" aria-live="polite"></p>
</div></section>`;

export const webWatchdogSettingsScript=String.raw`
const watchdogSettingPath='/v1/mock/web-watchdog-setting';
const watchdogView=globalThis.rundoInboxView?.mountWatchdog?.(by('watchdog-controls'));
const watchdogValue=watchdogView?undefined:by('watchdog-value');
let watchdogSetting,watchdogChoice=false,watchdogFeedback='';
const chosenWatchdog=()=>watchdogView?watchdogChoice:watchdogValue.checked;
function setWatchdogChoice(value){watchdogChoice=value;if(watchdogValue)watchdogValue.checked=value;}
function clearWatchdogSetting(){
  watchdogSetting=undefined;setWatchdogChoice(false);watchdogFeedback='';watchdogSettingControls(false);
}
function watchdogSettingControls(ready){
  const value=chosenWatchdog(),choiceEnabled=Boolean(ready&&watchdogSetting);
  const saveEnabled=Boolean(choiceEnabled&&typeof value==='boolean'&&value!==watchdogSetting.enabled);
  if(watchdogView){
    watchdogView.render({value,readEnabled:ready,choiceEnabled,saveEnabled,feedback:watchdogFeedback,
      read:readWatchdog,change:changeWatchdog,save:saveWatchdog});
    return;
  }
  by('watchdog-read').disabled=!ready;watchdogValue.disabled=!choiceEnabled;
  by('watchdog-save').disabled=!saveEnabled;by('watchdog-current').textContent=watchdogFeedback;
}
function renderWatchdogSetting(value){
  const row=value?.setting;
  if(value?.mockOnly!==true||typeof row?.enabled!=='boolean'||!Number.isSafeInteger(row.revision)||row.revision<0)
    throw Error('watchdog policy');
  watchdogSetting={enabled:row.enabled,revision:row.revision};setWatchdogChoice(row.enabled);
  watchdogFeedback=row.enabled?'当前已开启 Mock 连续错误保护。':'当前未开启；仍会按原策略核对。';
}
function changeWatchdog(value){
  if(!token||operation||!watchdogSetting||typeof value!=='boolean')return;
  setWatchdogChoice(value);controls();
}
function readWatchdog(){
  return act(async run=>{renderWatchdogSetting(await request(run,watchdogSettingPath));return '已读取 Mock 连续错误保护。';});
}
function saveWatchdog(){
  const prior=watchdogSetting,enabled=chosenWatchdog();
  if(!prior||typeof enabled!=='boolean'||enabled===prior.enabled)return;
  return act(async run=>{
    try{renderWatchdogSetting(await request(run,watchdogSettingPath,'POST',{enabled,revision:prior.revision}));}
    catch(error){
      if(operation===run&&!run.signal.aborted&&watchdogSetting===prior&&error.status===409){
        clearWatchdogSetting();watchdogFeedback='错误保护设置已变化，请重新读取。';
      }
      throw error;
    }
    return '保护设置已保存，只影响新任务树。';
  });
}
if(watchdogValue){
  by('watchdog-read').addEventListener('click',readWatchdog);
  watchdogValue.addEventListener('change',()=>changeWatchdog(watchdogValue.checked));
  by('watchdog-save').addEventListener('click',saveWatchdog);
}
`;
