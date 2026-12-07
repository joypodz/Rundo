export const webWatchdogSettingsHtml=`
<section id="settings-watchdog" hidden aria-labelledby="settings-watchdog-heading">
<h4 id="settings-watchdog-heading">Mock 连续错误保护</h4>
<p>默认关闭。开启后，仅新建的 Web Mock 任务树生效。已知执行连续三次查询失败时请求停止，仍需要执行端确认；没有收到接单回执时继续核对原请求。</p>
<button type="button" id="watchdog-read" disabled>读取保护设置</button>
<label><input type="checkbox" id="watchdog-value" disabled>连续三次查询失败时请求停止已知 Mock 执行</label>
<button type="button" id="watchdog-save" disabled>保存保护设置</button>
<p id="watchdog-current" aria-live="polite"></p>
</section>`;

export const webWatchdogSettingsScript=String.raw`
const watchdogSettingPath='/v1/mock/web-watchdog-setting',watchdogValue=by('watchdog-value');
let watchdogSetting;
function clearWatchdogSetting(){
  watchdogSetting=undefined;watchdogValue.checked=false;by('watchdog-current').textContent='';
}
function watchdogSettingControls(ready){
  by('watchdog-read').disabled=!ready;watchdogValue.disabled=!(ready&&watchdogSetting);
  by('watchdog-save').disabled=!(ready&&watchdogSetting&&watchdogValue.checked!==watchdogSetting.enabled);
}
function renderWatchdogSetting(value){
  const row=value?.setting;
  if(value?.mockOnly!==true||typeof row?.enabled!=='boolean'||!Number.isSafeInteger(row.revision)||row.revision<0)
    throw Error('watchdog policy');
  watchdogSetting={enabled:row.enabled,revision:row.revision};watchdogValue.checked=row.enabled;
  by('watchdog-current').textContent=row.enabled?'当前已开启 Mock 连续错误保护。':'当前未开启；仍会按原策略核对。';
}
by('watchdog-read').addEventListener('click',()=>act(async run=>{
  renderWatchdogSetting(await request(run,watchdogSettingPath));return '已读取 Mock 连续错误保护。';
}));
watchdogValue.addEventListener('change',controls);
by('watchdog-save').addEventListener('click',()=>{
  const prior=watchdogSetting,enabled=watchdogValue.checked;
  if(!prior||enabled===prior.enabled)return;
  return act(async run=>{
    renderWatchdogSetting(await request(run,watchdogSettingPath,'POST',{enabled,revision:prior.revision}));
    return '保护设置已保存，只影响新任务树。';
  });
});
`;
