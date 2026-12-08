export const webSessionModelsHtml=`
<section id="session-model-panel" hidden aria-labelledby="session-model-heading">
<h3 id="session-model-heading">模拟会话的模型与推理档位</h3>
<p>只显示当前合成会话报告的选项，不更改任何设置，也不唤醒 Agent。</p>
<button id="session-model-read" type="button" disabled>查看当前会话选项</button>
<button id="session-model-stop" type="button" hidden>关闭选项视图</button>
<p id="session-model-feedback" role="status"></p>
<div id="session-model-result" hidden></div>
</section>`;

export const webSessionModelsScript=String.raw`
let modelWatcher;
const modelViewLimit=16,modelPollMs=2500,modelReadTimeout=1750;
function mayReadMockModels(){
  return Boolean(token&&selected?.mockSessionModels&&selected.state==='running'&&selected.id===target.value.trim());
}
function mockModelControls(ready){
  const enabled=mayReadMockModels();
  if(!enabled&&modelWatcher)clearMockModelView();
  by('session-model-panel').hidden=!enabled;
  by('session-model-read').disabled=!ready||!enabled||Boolean(modelWatcher);
  by('session-model-stop').hidden=!modelWatcher;
}
function clearMockModelView(message=''){
  const watcher=modelWatcher;modelWatcher=undefined;
  watcher?.controller?.abort();clearTimeout(watcher?.timer);
  const result=by('session-model-result');
  result.textContent='';result.hidden=true;
  by('session-model-feedback').textContent=message;
}
function decodeMockModelGroups(result,id){
  const label=v=>typeof v==='string'&&v.length>0&&v.length<=100&&v.trim()===v&&!/[\p{C}\p{Zl}\p{Zp}]/u.test(v);
  if(result?.mockOnly!==true||result?.readOnly!==true||result.source!=='synthetic-acp-v2'||result.taskId!==id||
    !Array.isArray(result.groups)||result.groups.length>16)throw Error('model metadata');
  return result.groups.map(group=>{
    if(!group||!['model','thought_level'].includes(group.category)||!label(group.name)||
      !Array.isArray(group.choices)||group.choices.length<1||group.choices.length>48||
      !group.choices.every(row=>row&&label(row.name)&&typeof row.current==='boolean')||
      group.choices.filter(row=>row.current).length!==1)throw Error('model options');
    return {category:group.category,name:group.name,choices:group.choices.map(({name,current})=>({name,current}))};
  });
}
function renderMockModelGroups(groups){
  const box=by('session-model-result');box.textContent='';box.hidden=!groups.length;
  for(const group of groups){
    const title=document.createElement('h4'),list=document.createElement('ul');
    title.textContent=(group.category==='model'?'模型':'推理档位')+'：'+group.name;
    for(const option of group.choices){
      const row=document.createElement('li');row.textContent=(option.current?'当前：':'')+option.name;
      list.append(row);
    }
    box.append(title);box.append(list);
  }
}
async function readMockModels(watcher){
  const active=()=>modelWatcher===watcher&&token===watcher.token&&mayReadMockModels()&&selected.id===watcher.id;
  if(!active()){if(modelWatcher===watcher){clearMockModelView();controls();}return;}
  const controller=new AbortController();watcher.controller=controller;
  const timeout=setTimeout(()=>{
    controller.abort();
    if(active()){clearMockModelView('无法核实当前会话选项，已隐藏。');controls();}
  },modelReadTimeout);
  try{
    const response=await fetch(path(watcher.id)+'/mock-session-models',{
      method:'GET',cache:'no-store',credentials:'omit',redirect:'error',signal:controller.signal,
      headers:{authorization:'Bearer '+watcher.token},
    });
    if(!response.ok)throw Error('model lookup');
    const data=await response.json();
    if(!active()||controller.signal.aborted)return;
    const groups=decodeMockModelGroups(data,watcher.id);
    if(!groups.length){clearMockModelView('当前连接没有可核实的模型或推理选项。');controls();return;}
    renderMockModelGroups(groups);
    by('session-model-feedback').textContent='当前合成会话 · 只读';
    if(++watcher.reads<modelViewLimit)watcher.timer=setTimeout(()=>readMockModels(watcher),modelPollMs);
    else watcher.timer=setTimeout(()=>{
      if(modelWatcher!==watcher)return;
      clearMockModelView('查看已结束，可重新读取。');controls();
    },modelPollMs);
  }catch{
    if(active()){clearMockModelView('无法核实当前会话选项，已隐藏。');controls();}
  }finally{clearTimeout(timeout);}
}
by('session-model-read').addEventListener('click',()=>{
  if(operation||modelWatcher||!mayReadMockModels())return;
  const watcher={id:selected.id,token,reads:0};modelWatcher=watcher;controls();
  by('session-model-feedback').textContent='正在读取当前会话…';
  return readMockModels(watcher);
});
by('session-model-stop').addEventListener('click',()=>{clearMockModelView();controls();});
`;
