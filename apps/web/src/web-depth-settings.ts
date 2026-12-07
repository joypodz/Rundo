export const webDepthSettingsHtml=`
<section id="settings-depth" hidden aria-labelledby="settings-depth-heading">
<h4 id="settings-depth-heading">新 Mock 任务的子任务深度</h4>
<p>一级允许主任务创建子任务，二级允许子任务再拆一层。只影响今后创建的 Web Mock 任务；直连始终不能创建子任务。</p>
<button type="button" id="depth-read" disabled>读取深度设置</button>
<label for="depth-value">最大嵌套深度</label>
<select id="depth-value" disabled><option value="2">二级（默认）</option><option value="1">一级</option></select>
<button type="button" id="depth-save" disabled>保存深度设置</button>
<p id="depth-current" aria-live="polite"></p>
</section>`;

export const webDepthSettingsScript=String.raw`
const webDepthPath='/v1/mock/web-depth-setting';
const depthValue=by('depth-value');
let webDepth;
function clearWebDepth(){
  webDepth=undefined;depthValue.value='2';by('depth-current').textContent='';
}
function depthControls(ready){
  by('depth-read').disabled=!ready;depthValue.disabled=!(ready&&webDepth);
  by('depth-save').disabled=!(ready&&webDepth&&['1','2'].includes(depthValue.value)&&Number(depthValue.value)!==webDepth.depth);
}
function renderWebDepth(response){
  const row=response?.setting;
  if(response?.mockOnly!==true||![1,2].includes(row?.depth)||!Number.isSafeInteger(row?.revision)||row.revision<0)
    throw Error('depth setting');
  webDepth={depth:row.depth,revision:row.revision};
  depthValue.value=String(row.depth);by('depth-current').textContent='当前设置：最多 '+row.depth+' 层子任务。';
}
by('depth-read').addEventListener('click',()=>act(async run=>{
  renderWebDepth(await request(run,webDepthPath));
  return '已读取 Web Mock 子任务深度设置。';
}));
depthValue.addEventListener('change',controls);
by('depth-save').addEventListener('click',()=>{
  const current=webDepth,depth=Number(depthValue.value);
  if(!current||![1,2].includes(depth)||depth===current.depth)return;
  return act(async run=>{
    renderWebDepth(await request(run,webDepthPath,'POST',{depth,revision:current.revision}));
    return '已保存深度限制，只影响新建的 Web Mock 任务。';
  });
});
`;
