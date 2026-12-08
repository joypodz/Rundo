import {webWatchdogSettingsHtml} from './web-watchdog-settings.ts';
import {webActionSettingsHtml} from './web-action-settings.ts';
import {webStepSettingsHtml} from './web-step-settings.ts';
import {webDepthSettingsHtml} from './web-depth-settings.ts';
import {webComposerPreferenceHtml} from './web-composer-preferences.ts';
import {webApprovalSettingsHtml} from './web-approval-settings.ts';
import {webAgentCatalogHtml} from './web-agent-catalog.ts';
import {webTaskPairingHtml} from './web-task-pairing.ts';
import {webThreadPreviewHtml} from './web-thread-preview.ts';

export const webSettingsHtml=`
<dialog class="local-settings" id="local-settings" aria-labelledby="settings-heading">
<div class="settings-title"><h2 id="settings-heading">本机 Mock 设置</h2>
<div class="actions"><button id="settings-lock" type="button">锁定</button><button id="settings-close" type="button">关闭设置</button></div></div>
<div class="settings-grid">
<nav id="settings-nav" aria-label="设置分区">
<button type="button" id="settings-show-providers" aria-controls="settings-providers" aria-pressed="false">Agent 声明</button>
<button type="button" id="settings-show-orchestration" aria-controls="settings-orchestration" aria-pressed="false">主会话与分派</button>
<button type="button" id="settings-show-nodes" aria-controls="settings-nodes" aria-pressed="false">设备与渠道</button>
<button type="button" id="settings-show-safety" aria-controls="settings-safety" aria-pressed="false">审批与安全</button>
</nav>
<div>
<section id="settings-providers" hidden aria-labelledby="settings-provider-heading">
<h3 id="settings-provider-heading">Agent 声明与接入</h3>
<p>此预览不认证或运行真实 Agent，不收集登录信息和密钥。</p>
<p id="settings-no-catalog">此实例未开启 Agent 声明清单。</p>
<div id="settings-catalog" hidden>${webAgentCatalogHtml}</div>
</section>
<section id="settings-orchestration" hidden aria-labelledby="settings-orchestration-heading">
<h3 id="settings-orchestration-heading">主会话与分派</h3>
<p id="settings-modes"></p><p>每个任务仍可单独选择提交方式。</p>
${webComposerPreferenceHtml}
${webDepthSettingsHtml}
${webStepSettingsHtml}
</section>
<section id="settings-nodes" hidden aria-labelledby="settings-nodes-heading">
<h3 id="settings-nodes-heading">端云设备与模拟渠道</h3>
<p id="settings-no-nodes">此实例未开启模拟配对和渠道。</p>
<section id="settings-workspace-aliases" hidden aria-labelledby="settings-workspace-heading">
<h4 id="settings-workspace-heading">本机已授权工作区别名</h4>
<p>仅显示别名和可用状态，不显示目录路径。这里不能修改授权或读取文件。</p>
<div id="settings-workspace-controls">
<button id="settings-workspace-read" type="button" disabled>核对工作区别名</button>
<pre id="settings-workspace-output" role="status"></pre>
</div>
</section>
<div id="settings-pairing" hidden>${webTaskPairingHtml}</div>
<div id="settings-channels" hidden>${webThreadPreviewHtml}</div>
</section>
<section id="settings-safety" hidden aria-labelledby="settings-safety-heading">
<h3 id="settings-safety-heading">审批与安全</h3>
<div id="settings-approval" hidden>${webApprovalSettingsHtml}</div>
${webActionSettingsHtml}
${webWatchdogSettingsHtml}
<p id="settings-no-approval">此实例未开启 Web 本机审批设置。</p>
<p id="settings-schedules"></p>
<section id="settings-mock-budget" hidden aria-labelledby="mock-budget-heading">
<h4 id="mock-budget-heading" tabindex="-1">每日模拟额度（UTC）</h4>
<p>单位为虚构点数，并非金额。启动演练后按预约日记为模拟已用；未启动即释放或到期的预约归还占用。</p>
<div id="mock-budget-controls">
<button id="mock-budget-read" type="button" disabled>读取模拟额度</button>
<form id="mock-budget-form" autocomplete="off">
<label for="mock-budget-limit">每日模拟点数上限（0–1000）</label>
<input id="mock-budget-limit" type="number" min="0" max="1000" step="1" disabled>
<button id="mock-budget-save" type="submit" disabled>保存模拟额度</button>
<button id="mock-budget-clear" type="button" disabled>清除模拟额度</button>
</form>
<pre id="mock-budget-output" aria-live="polite"></pre>
</div>
</section>
<p>此预览不设置真实花费，也不会调用收费服务。</p>
</section>
</div>
</div>
<p id="settings-feedback" role="status"></p>
</dialog>`;

export const webSettingsScript=String.raw`
const settingsPanels=['providers','orchestration','nodes','safety'];
const settingsLabels=['Agent 声明','主会话与分派','设备与渠道','审批与安全'];
const settingsDialog=by('local-settings');
const settingsView=inboxView?globalThis.rundoInboxView.mountSettings(by('settings-nav')):null;
let settingsRevision=0,settingsActive=false;
let aliasVisit=0,aliasOutput='';
const aliasView=inboxView?globalThis.rundoInboxView.mountWorkspaceAliases?.(by('settings-workspace-controls')):null;
function aliasPanelActive(){
  return Boolean(token&&settingsActive&&!by('settings-nodes').hidden&&!by('settings-workspace-aliases').hidden);
}
function aliasControls(ready){
  const readEnabled=Boolean(ready&&aliasPanelActive());
  if(aliasView){aliasView.render({readEnabled,output:aliasOutput,read:readWorkspaceAliases});return;}
  by('settings-workspace-read').disabled=!readEnabled;
  by('settings-workspace-output').textContent=aliasOutput;
}

let mockBudget,mockBudgetText='',mockBudgetOutput='';
const mockBudgetPath='/v1/mock/hosted/budget';
const mockBudgetView=globalThis.rundoInboxView?.mountBudgetPreference?.(by('mock-budget-controls'));
const mockBudgetLimit=mockBudgetView?undefined:by('mock-budget-limit');
const chosenBudget=()=>mockBudgetView?mockBudgetText:mockBudgetLimit.value;
const parseBudget=value=>typeof value==='string'&&/^(0|[1-9][0-9]{0,3})$/.test(value)&&Number(value)<=1000?Number(value):undefined;
function setBudgetInput(value){mockBudgetText=value;if(mockBudgetLimit)mockBudgetLimit.value=value;}
function budgetPanelActive(){return Boolean(token&&settingsActive&&!by('settings-safety').hidden&&!by('settings-mock-budget').hidden);}
function clearMockBudget(){mockBudget=undefined;setBudgetInput('');mockBudgetOutput='';mockBudgetControls(false);}
function mockBudgetControls(ready){
  const allowed=Boolean(ready&&budgetPanelActive()),choiceEnabled=Boolean(allowed&&mockBudget);
  const text=chosenBudget(),next=parseBudget(text);
  const saveEnabled=Boolean(choiceEnabled&&next!==undefined&&next!==mockBudget.dailyLimit);
  const clearEnabled=Boolean(choiceEnabled&&mockBudget.dailyLimit!==null);
  if(mockBudgetView){
    mockBudgetView.render({text,readEnabled:allowed,choiceEnabled,saveEnabled,clearEnabled,output:mockBudgetOutput,
      read:readMockBudget,change:changeMockBudget,save:saveMockBudget,clear:clearSavedMockBudget});
    return;
  }
  by('mock-budget-read').disabled=!allowed;
  mockBudgetLimit.disabled=!choiceEnabled;
  by('mock-budget-save').disabled=!saveEnabled;by('mock-budget-clear').disabled=!clearEnabled;
  by('mock-budget-output').textContent=mockBudgetOutput;
}
function settingsControls(ready){
  by('settings-open').disabled=!ready;
  const pulseEntry=by('web-pulse-budget');
  pulseEntry.disabled=!ready||settingsActive||pulseEntry.hidden;
  aliasControls(ready);
  mockBudgetControls(ready);
}
function settingsTab(name){
  for(const panel of settingsPanels){
    by('settings-'+panel).hidden=panel!==name;
    if(!settingsView)by('settings-show-'+panel).setAttribute('aria-pressed',String(panel===name));
  }
  if(settingsView){
    const revision=settingsRevision;
    settingsView.render(settingsPanels.map((panel,index)=>({
      panel,id:'settings-show-'+panel,label:settingsLabels[index],active:panel===name,
    })),panel=>{if(token&&settingsActive&&revision===settingsRevision&&settingsPanels.includes(panel))settingsTab(panel);});
  }
  if(name!=='nodes'){aliasVisit++;aliasOutput='';}
  aliasControls(Boolean(token&&!operation));
  catalogPanelChange(name);
  pairInventoryPanelChange(name);
  threadPreviewPanelChange(name);
  mockBudgetControls(Boolean(token&&!operation));
}
function resetSettings(){
  settingsRevision++;settingsActive=false;
  if(settingsDialog.open)settingsDialog.close();
  settingsTab('');resetThreadPreview();by('pair-inventory').hidden=true;
  resetCatalog();
  clearMockBudget();
  by('settings-mock-budget').hidden=true;
  by('settings-workspace-aliases').hidden=true;
  for(const id of ['settings-catalog','catalog-web-declarations','settings-pairing','settings-channels','settings-approval','settings-composer-default','settings-depth','settings-steps','settings-action-budget','settings-watchdog'])by(id).hidden=true;
  by('settings-feedback').textContent=by('settings-modes').textContent=by('settings-schedules').textContent='';
}
function settingsFeedback(message){if(settingsActive)by('settings-feedback').textContent=message;}
by('settings-close').addEventListener('click',resetSettings);
by('settings-lock').addEventListener('click',lock);
settingsDialog.addEventListener('close',()=>{if(settingsActive&&!settingsDialog.open)resetSettings();});
if(!settingsView)for(const name of settingsPanels)by('settings-show-'+name).addEventListener('click',()=>{if(settingsActive)settingsTab(name);});
function openLocalSettings(panel='providers'){
  if(!token||operation||settingsActive||!['providers','safety'].includes(panel))return;
  const revision=++settingsRevision;
  return act(async run=>{
    const cap=await request(run,'/v1/mock/capabilities');
    if(revision!==settingsRevision)throw Error('stale settings');
    if(cap?.v!==1||cap.mode!=='mock-only'||cap.realProviders!==false||!['sqlite','postgres'].includes(cap.storage)||
      typeof cap.driver?.id!=='string'||!cap.local||typeof cap.local!=='object')throw Error('unsupported settings');
    const webLite=cap.storage==='sqlite'&&cap.driver.id==='preview-mock',catalog=cap.local.agentCatalog===true,
      pairing=cap.local.pairing===true,channel=cap.local.channelFixture===true;
    const budgetAvailable=webLite&&cap.local.hostedReservations===true;
    if(panel==='safety'&&!budgetAvailable){clearPulseBudget();return '当前实例未开启模拟额度。';}
    by('settings-catalog').hidden=!catalog;by('settings-no-catalog').hidden=catalog;
    by('catalog-web-declarations').hidden=!(catalog&&webLite&&cap.local.webAgentDeclarations===true);
    by('pair-inventory').hidden=!(pairing&&cap.local.devices===true);
    by('settings-pairing').hidden=!pairing;by('settings-channels').hidden=!channel;by('settings-no-nodes').hidden=pairing||channel;
    by('settings-workspace-aliases').hidden=!(cap.driver.id==='preview-mock'&&cap.local.workspaceAliases===true);
    by('settings-composer-default').hidden=!webLite;
    by('settings-depth').hidden=!(webLite&&cap.local.children===true);
    by('settings-steps').hidden=!(webLite&&cap.local.children===true);
    by('settings-action-budget').hidden=!webLite;
    by('settings-watchdog').hidden=!webLite;
    by('settings-mock-budget').hidden=!budgetAvailable;
    by('settings-approval').hidden=!webLite;by('settings-no-approval').hidden=webLite;
    by('settings-modes').textContent=webLite?
      (cap.local.children===true?'可在输入框切换普通 Mock、直连 Mock 和智能分派草案。直连不会创建子任务。':
        '普通 Mock 和直连 Mock 可用；此实例未启用模拟分派计划。'):
      '当前实例只提供普通 Mock 提交。';
    by('settings-schedules').textContent=cap.local.schedules===true?
      '只读和 Observe 巡检可在工作台设置；Observe 只保存待复核提议。':
      cap.local.scheduleSnapshots===true?'可在工作台读取 PostgreSQL 合成巡检快照，不创建或执行巡检。':'当前实例未开启本机巡检。';
    settingsTab(panel);
    settingsDialog.showModal();settingsActive=true;
    if(panel==='safety')by('mock-budget-heading').focus();
    return '已核对本机 Mock 设置，不连接任何真实服务。';
  });
}
by('settings-open').addEventListener('click',()=>openLocalSettings());
function readWorkspaceAliases(){
  if(!aliasPanelActive()||operation)return;
  const visit=aliasVisit,active=()=>visit===aliasVisit&&aliasPanelActive();
  aliasOutput='';
  return act(async run=>{
    let value;
    try{value=await request(run,'/v1/mock/local-workspace-aliases');}
    catch(error){if(!active())return '已离开工作区别名面板。';throw error;}
    if(!active())return '已离开工作区别名面板。';
    if(value?.mockOnly!==true||!Array.isArray(value.workspaces)||value.workspaces.length>32||
      !value.workspaces.every(row=>typeof row?.alias==='string'&&/^[a-z0-9][a-z0-9-]{0,39}$/.test(row.alias)&&
        ['available','unavailable'].includes(row.state)))throw Error('workspace aliases');
    aliasOutput=value.workspaces.map(row=>row.alias+'：'+(row.state==='available'?'可用':'不可用')).join('\n')||'没有已授权工作区。';
    return '只读核对完成，没有打开工作区文件。';
  });
}
if(!aliasView)by('settings-workspace-read').addEventListener('click',readWorkspaceAliases);
function showMockBudget(value){
  const integer=n=>Number.isSafeInteger(n)&&n>=0;
  if(value?.mockOnly!==true||value.unit!=='mock-credit'||value.timeZone!=='UTC'||!integer(value.dayStart)||
    !integer(value.used)||!integer(value.held)||(value.dailyLimit!==null&&(!integer(value.dailyLimit)||value.dailyLimit>1000))||
    value.remaining!==(value.dailyLimit===null?null:Math.max(0,value.dailyLimit-value.used-value.held)))throw Error('mock budget');
  const output=JSON.stringify({上限:value.dailyLimit,已用:value.used,已预约:value.held,
    可用:value.remaining,单位:'模拟点数',日期UTC:new Date(value.dayStart).toISOString().slice(0,10)},null,2);
  mockBudget={dailyLimit:value.dailyLimit};
  setBudgetInput(value.dailyLimit===null?'':String(value.dailyLimit));mockBudgetOutput=output;
}
function changeMockBudget(value){
  if(!budgetPanelActive()||operation||!mockBudget||typeof value!=='string')return;
  setBudgetInput(value);controls();
}
function readMockBudget(){
  if(!budgetPanelActive())return;
  const revision=settingsRevision;
  return act(async run=>{
    const value=await request(run,mockBudgetPath);
    if(revision!==settingsRevision||!budgetPanelActive())return '已关闭额度设置。';
    showMockBudget(value);return '已读取模拟额度，没有真实费用。';
  });
}
function persistMockBudget(limit){
  if(!budgetPanelActive()||!mockBudget||limit===mockBudget.dailyLimit)return;
  const revision=settingsRevision,expected=mockBudget.dailyLimit;
  return act(async run=>{
    try{
      const value=await request(run,mockBudgetPath,'POST',{expected,limit});
      if(revision!==settingsRevision||!budgetPanelActive())return '已关闭额度设置。';
      showMockBudget(value);startPulse(token);
      return limit===null?'已清除模拟额度，不会产生真实费用。':'已保存模拟额度，不会产生真实费用。';
    }catch(error){
      if(operation===run&&!run.signal.aborted&&revision===settingsRevision&&budgetPanelActive()&&error.status===409)
        clearMockBudget();
      throw error;
    }
  });
}
function saveMockBudget(){
  const value=parseBudget(chosenBudget());
  if(value!==undefined)return persistMockBudget(value);
}
function clearSavedMockBudget(){
  if(mockBudget&&mockBudget.dailyLimit!==null)return persistMockBudget(null);
}
if(!mockBudgetView){
  by('mock-budget-read').addEventListener('click',readMockBudget);
  mockBudgetLimit.addEventListener('input',()=>changeMockBudget(mockBudgetLimit.value));
  by('mock-budget-form').addEventListener('submit',event=>{event.preventDefault();return saveMockBudget();});
  by('mock-budget-clear').addEventListener('click',clearSavedMockBudget);
}
`;
