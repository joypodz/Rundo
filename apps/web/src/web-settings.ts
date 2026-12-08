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
<p>此预览没有真实计费，不能设置每日花费上限，也不会调用真实服务。</p>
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
function settingsControls(ready){by('settings-open').disabled=!ready;}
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
}
function resetSettings(){
  settingsRevision++;settingsActive=false;
  if(settingsDialog.open)settingsDialog.close();
  settingsTab('');clearPairInventory();resetThreadPreview();by('pair-inventory').hidden=true;
  resetCatalog();
  for(const id of ['settings-catalog','catalog-web-declarations','settings-pairing','settings-channels','settings-approval','settings-composer-default','settings-depth','settings-steps','settings-action-budget','settings-watchdog'])by(id).hidden=true;
  by('settings-feedback').textContent=by('settings-modes').textContent=by('settings-schedules').textContent='';
}
function settingsFeedback(message){if(settingsActive)by('settings-feedback').textContent=message;}
by('settings-close').addEventListener('click',resetSettings);
by('settings-lock').addEventListener('click',lock);
settingsDialog.addEventListener('close',()=>{if(settingsActive&&!settingsDialog.open)resetSettings();});
if(!settingsView)for(const name of settingsPanels)by('settings-show-'+name).addEventListener('click',()=>{if(settingsActive)settingsTab(name);});
by('settings-open').addEventListener('click',()=>{
  if(!token||operation||settingsActive)return;
  const revision=++settingsRevision;
  return act(async run=>{
    const cap=await request(run,'/v1/mock/capabilities');
    if(revision!==settingsRevision)throw Error('stale settings');
    if(cap?.v!==1||cap.mode!=='mock-only'||cap.realProviders!==false||!['sqlite','postgres'].includes(cap.storage)||
      typeof cap.driver?.id!=='string'||!cap.local||typeof cap.local!=='object')throw Error('unsupported settings');
    const webLite=cap.storage==='sqlite'&&cap.driver.id==='preview-mock',catalog=cap.local.agentCatalog===true,
      pairing=cap.local.pairing===true,channel=cap.local.channelFixture===true;
    by('settings-catalog').hidden=!catalog;by('settings-no-catalog').hidden=catalog;
    by('catalog-web-declarations').hidden=!(catalog&&webLite&&cap.local.webAgentDeclarations===true);
    by('pair-inventory').hidden=!(pairing&&cap.local.devices===true);
    by('settings-pairing').hidden=!pairing;by('settings-channels').hidden=!channel;by('settings-no-nodes').hidden=pairing||channel;
    by('settings-composer-default').hidden=!webLite;
    by('settings-depth').hidden=!(webLite&&cap.local.children===true);
    by('settings-steps').hidden=!(webLite&&cap.local.children===true);
    by('settings-action-budget').hidden=!webLite;
    by('settings-watchdog').hidden=!webLite;
    by('settings-approval').hidden=!webLite;by('settings-no-approval').hidden=webLite;
    by('settings-modes').textContent=webLite?
      (cap.local.children===true?'可在输入框切换普通 Mock、直连 Mock 和智能分派草案。直连不会创建子任务。':
        '普通 Mock 和直连 Mock 可用；此实例未启用模拟分派计划。'):
      '当前实例只提供普通 Mock 提交。';
    by('settings-schedules').textContent=cap.local.schedules===true?
      '只读和 Observe 巡检可在工作台设置；Observe 只保存待复核提议。':'当前实例未开启本机巡检。';
    settingsTab('providers');
    settingsDialog.showModal();settingsActive=true;
    return '已核对本机 Mock 设置，不连接任何真实服务。';
  });
});
`;
