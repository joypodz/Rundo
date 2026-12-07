export const webTaskSteerHtml=`
<section aria-labelledby="steer-heading"><h2 id="steer-heading">运行中任务转向</h2>
<p>只向当前运行中的 Mock 任务提交显式指令。确认丢失时会显示待核对，不会自动重放。</p>
<button id="steer-list" disabled>读取转向记录</button>
<form id="steer-form" autocomplete="off">
<label for="steer-text">Mock 补充指令</label><textarea id="steer-text" maxlength="1000" rows="2" required></textarea>
<button id="steer-send" type="submit" disabled>提交 Mock 转向</button>
</form><pre id="steer-output" aria-label="转向记录状态"></pre></section>`;

export const webTaskSteerScript=String.raw`
let steerSupported=false,steerDraft;
const steerStates=new Set(['pending','sending','review','acknowledged','cancelled']);
function resetSteering(){
  steerSupported=false;steerDraft=undefined;by('steer-text').value='';by('steer-output').textContent='';
}
function steerControls(current){
  by('steer-list').disabled=!current;
  by('steer-send').disabled=!(current&&steerSupported&&selected?.state==='running');
}
async function readSteering(run,id,check){
  if(check){
    const capability=await request(run,'/v1/mock/capabilities');
    steerSupported=capability?.mode==='mock-only'&&capability.realProviders===false&&capability.driver?.steering===true;
    if(!steerSupported){by('steer-output').textContent='';return '当前预览未启用模拟转向。';}
  }
  const {requests}=await request(run,path(id)+'/steering');
  if(!Array.isArray(requests)||requests.length>8||
    !requests.every(item=>item&&uuid.test(item.id)&&steerStates.has(item.state)))throw Error('steering');
  by('steer-output').textContent=JSON.stringify(requests.map(({id,state})=>({id,state})),null,2);
  return '已读取转向状态。';
}
by('steer-list').addEventListener('click',()=>{
  const id=chosenTask();if(!id)return;
  return act(run=>readSteering(run,id,true));
});
by('steer-form').addEventListener('submit',event=>{
  event.preventDefault();
  const id=chosenTask(),text=by('steer-text').value.trim();
  if(!id||!steerSupported||selected?.state!=='running'||!text||text.length>1000)return;
  return act(async run=>{
    const fingerprint=JSON.stringify([id,text]);
    if(steerDraft?.fingerprint!==fingerprint)steerDraft={fingerprint,requestId:crypto.randomUUID()};
    const saved=await request(run,path(id)+'/steering','POST',{requestId:steerDraft.requestId,text});
    if(!uuid.test(saved?.id)||typeof saved.duplicate!=='boolean')throw Error('steering');
    steerDraft=undefined;by('steer-text').value='';
    await readSteering(run,id,false);
    return '转向已入账；是否接收请看记录，不会把未确认当成完成。';
  });
});
`;
