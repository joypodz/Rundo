export const webActionSettingsHtml=`
<section id="settings-action-budget" hidden aria-labelledby="settings-action-heading">
<h4 id="settings-action-heading">新 Web Mock 任务的动作配额</h4>
<p>创建一个子任务或接受一次转向各计一个动作；同一请求重试不重复计数。只限制新任务树，不是模型步数、Token 或计费。</p>
<div id="action-limit-controls">
<button type="button" id="action-limit-read" disabled>读取动作配额</button>
<label for="action-limit-value">每个任务树的动作上限（1–30）</label>
<input type="number" id="action-limit-value" min="1" max="30" step="1" value="30" disabled>
<button type="button" id="action-limit-save" disabled>保存动作配额</button>
<p id="action-limit-current" aria-live="polite"></p>
</div></section>`;

export const webActionSettingsScript=String.raw`
const actionSettingPath='/v1/mock/web-action-setting';
const actionLimitView=globalThis.rundoInboxView?.mountActionLimit?.(by('action-limit-controls'));
const actionLimitValue=actionLimitView?undefined:by('action-limit-value');
let actionSetting,actionLimitChoice='30',actionLimitFeedback='';
const chosenActionLimit=()=>actionLimitView?actionLimitChoice:actionLimitValue.value;
function parseMockActionLimit(value){return typeof value==='string'&&/^(?:[1-9]|[12][0-9]|30)$/.test(value)?Number(value):undefined;}
function setActionLimitChoice(value){actionLimitChoice=value;if(actionLimitValue)actionLimitValue.value=value;}
function clearActionSetting(){
  actionSetting=undefined;setActionLimitChoice('30');actionLimitFeedback='';actionSettingControls(false);
}
function actionSettingControls(ready){
  const value=chosenActionLimit(),limit=parseMockActionLimit(value),choiceEnabled=Boolean(ready&&actionSetting);
  const saveEnabled=Boolean(choiceEnabled&&limit!==undefined&&limit!==actionSetting.limit);
  if(actionLimitView){
    actionLimitView.render({value,readEnabled:ready,choiceEnabled,saveEnabled,feedback:actionLimitFeedback,
      read:readActionLimit,change:changeActionLimit,save:saveActionLimit});
    return;
  }
  by('action-limit-read').disabled=!ready;actionLimitValue.disabled=!choiceEnabled;
  by('action-limit-save').disabled=!saveEnabled;by('action-limit-current').textContent=actionLimitFeedback;
}
function renderActionSetting(value){
  const row=value?.setting;
  if(value?.mockOnly!==true||!Number.isInteger(row?.limit)||row.limit<1||row.limit>30||
    !Number.isSafeInteger(row.revision)||row.revision<0)throw Error('action policy');
  actionSetting={limit:row.limit,revision:row.revision};setActionLimitChoice(String(row.limit));
  actionLimitFeedback='当前设置：每个新任务树最多 '+row.limit+' 个 Mock 动作。';
}
function changeActionLimit(value){
  if(!token||operation||!actionSetting||typeof value!=='string')return;
  setActionLimitChoice(value);controls();
}
function readActionLimit(){
  return act(async run=>{renderActionSetting(await request(run,actionSettingPath));return '已读取 Mock 动作配额。';});
}
function saveActionLimit(){
  const prior=actionSetting,limit=parseMockActionLimit(chosenActionLimit());
  if(!prior||limit===undefined||limit===prior.limit)return;
  return act(async run=>{
    try{renderActionSetting(await request(run,actionSettingPath,'POST',{limit,revision:prior.revision}));}
    catch(error){
      if(operation===run&&!run.signal.aborted&&actionSetting===prior&&error.status===409){
        clearActionSetting();actionLimitFeedback='动作配额已变化，请重新读取。';
      }
      throw error;
    }
    return '已保存动作配额，只影响新任务树。';
  });
}
if(actionLimitValue){
  by('action-limit-read').addEventListener('click',readActionLimit);
  actionLimitValue.addEventListener('input',()=>changeActionLimit(actionLimitValue.value));
  by('action-limit-save').addEventListener('click',saveActionLimit);
}
`;
