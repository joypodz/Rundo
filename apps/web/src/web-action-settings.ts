export const webActionSettingsHtml=`
<section id="settings-action-budget" hidden aria-labelledby="settings-action-heading">
<h4 id="settings-action-heading">新 Web Mock 任务的动作配额</h4>
<p>创建一个子任务或接受一次转向各计一个动作；同一请求重试不重复计数。只限制新任务树，不是模型步数、Token 或计费。</p>
<button type="button" id="action-limit-read" disabled>读取动作配额</button>
<label for="action-limit-value">每个任务树的动作上限（1–30）</label>
<input type="number" id="action-limit-value" min="1" max="30" step="1" value="30" disabled>
<button type="button" id="action-limit-save" disabled>保存动作配额</button>
<p id="action-limit-current" aria-live="polite"></p>
</section>`;

export const webActionSettingsScript=String.raw`
const actionSettingPath='/v1/mock/web-action-setting',actionLimitValue=by('action-limit-value');
let actionSetting;
function parseMockActionLimit(value){return /^(?:[1-9]|[12][0-9]|30)$/.test(value)?Number(value):undefined;}
function clearActionSetting(){
  actionSetting=undefined;actionLimitValue.value='30';by('action-limit-current').textContent='';
}
function actionSettingControls(ready){
  const limit=parseMockActionLimit(actionLimitValue.value);
  by('action-limit-read').disabled=!ready;actionLimitValue.disabled=!(ready&&actionSetting);
  by('action-limit-save').disabled=!(ready&&actionSetting&&limit!==undefined&&limit!==actionSetting.limit);
}
function renderActionSetting(value){
  const row=value?.setting;
  if(value?.mockOnly!==true||!Number.isInteger(row?.limit)||row.limit<1||row.limit>30||
    !Number.isSafeInteger(row.revision)||row.revision<0)throw Error('action policy');
  actionSetting={limit:row.limit,revision:row.revision};actionLimitValue.value=String(row.limit);
  by('action-limit-current').textContent='当前设置：每个新任务树最多 '+row.limit+' 个 Mock 动作。';
}
by('action-limit-read').addEventListener('click',()=>act(async run=>{
  renderActionSetting(await request(run,actionSettingPath));
  return '已读取 Mock 动作配额。';
}));
actionLimitValue.addEventListener('input',controls);
by('action-limit-save').addEventListener('click',()=>{
  const prior=actionSetting,limit=parseMockActionLimit(actionLimitValue.value);
  if(!prior||limit===undefined||limit===prior.limit)return;
  return act(async run=>{
    renderActionSetting(await request(run,actionSettingPath,'POST',{limit,revision:prior.revision}));
    return '已保存动作配额，只影响新任务树。';
  });
});
`;
