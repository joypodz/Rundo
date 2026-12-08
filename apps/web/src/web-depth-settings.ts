export const webDepthSettingsHtml=`
<section id="settings-depth" hidden aria-labelledby="settings-depth-heading">
<h4 id="settings-depth-heading">新 Mock 任务的子任务深度</h4>
<p>一级允许主任务创建子任务，二级允许子任务再拆一层。只影响今后创建的 Web Mock 任务；直连始终不能创建子任务。</p>
<div id="depth-controls">
<button type="button" id="depth-read" disabled>读取深度设置</button>
<label for="depth-value">最大嵌套深度</label>
<select id="depth-value" disabled><option value="2">二级（默认）</option><option value="1">一级</option></select>
<button type="button" id="depth-save" disabled>保存深度设置</button>
<p id="depth-current" aria-live="polite"></p>
</div></section>`;

export const webDepthSettingsScript=String.raw`
const webDepthPath='/v1/mock/web-depth-setting';
const depthView=globalThis.rundoInboxView?.mountDepthPreference?.(by('depth-controls'));
const depthValue=depthView?undefined:by('depth-value');
let webDepth,depthChoice='2',depthFeedback='';
const validDepth=value=>value==='1'||value==='2';
const chosenDepth=()=>depthView?depthChoice:depthValue.value;
function setDepthChoice(value){depthChoice=value;if(depthValue)depthValue.value=value;}
function clearWebDepth(){
  webDepth=undefined;setDepthChoice('2');depthFeedback='';depthControls(false);
}
function depthControls(ready){
  const value=chosenDepth(),choiceEnabled=Boolean(ready&&webDepth);
  const saveEnabled=Boolean(choiceEnabled&&validDepth(value)&&Number(value)!==webDepth.depth);
  if(depthView){
    depthView.render({value,readEnabled:ready,choiceEnabled,saveEnabled,feedback:depthFeedback,
      read:readDepthPreference,change:changeDepthPreference,save:saveDepthPreference});
    return;
  }
  by('depth-read').disabled=!ready;depthValue.disabled=!choiceEnabled;by('depth-save').disabled=!saveEnabled;
  by('depth-current').textContent=depthFeedback;
}
function renderWebDepth(response){
  const row=response?.setting;
  if(response?.mockOnly!==true||![1,2].includes(row?.depth)||!Number.isSafeInteger(row?.revision)||row.revision<0)
    throw Error('depth setting');
  webDepth={depth:row.depth,revision:row.revision};
  setDepthChoice(String(row.depth));depthFeedback='当前设置：最多 '+row.depth+' 层子任务。';
}
function changeDepthPreference(value){
  if(!token||operation||!webDepth||!validDepth(value))return;
  setDepthChoice(value);controls();
}
function readDepthPreference(){
  return act(async run=>{renderWebDepth(await request(run,webDepthPath));return '已读取 Web Mock 子任务深度设置。';});
}
function saveDepthPreference(){
  const current=webDepth,value=chosenDepth(),depth=Number(value);
  if(!current||!validDepth(value)||depth===current.depth)return;
  return act(async run=>{
    try{renderWebDepth(await request(run,webDepthPath,'POST',{depth,revision:current.revision}));}
    catch(error){
      if(operation===run&&!run.signal.aborted&&webDepth===current&&error.status===409){
        clearWebDepth();depthFeedback='深度设置已变化，请重新读取。';
      }
      throw error;
    }
    return '已保存深度限制，只影响新建的 Web Mock 任务。';
  });
}
if(depthValue){
  by('depth-read').addEventListener('click',readDepthPreference);
  depthValue.addEventListener('change',()=>changeDepthPreference(depthValue.value));
  by('depth-save').addEventListener('click',saveDepthPreference);
}
`;
