export const webTaskRoutingHtml=`
<section aria-labelledby="routing-heading"><h2 id="routing-heading">执行选择与短文本</h2>
<form id="route-form" autocomplete="off">
<label for="route-location">模拟运行位置</label>
<select id="route-location"><option value="hosted">托管</option><option value="local">本机设备</option></select>
<label><input id="route-recovery" type="checkbox">要求支持恢复</label>
<button id="route-check" type="submit" disabled>查看模拟执行计划</button>
</form>
<form id="fast-form" autocomplete="off">
<label for="fast-input">短文本（不调用模型）</label><textarea id="fast-input" rows="2" required maxlength="2000"></textarea>
<label for="fast-operation">操作</label>
<select id="fast-operation"><option value="count">字数、行数和字节数</option><option value="trim-lines">删除行尾空白</option></select>
<button id="fast-run" type="submit" disabled>运行文本操作</button></form>
<pre id="route-output" aria-label="模拟执行计划或短文本结果"></pre></section>`;

export const webTaskRoutingScript=String.raw`
function resetRouting(){
  by('fast-input').value='';by('fast-operation').value='count';by('route-location').value='hosted';
  by('route-recovery').checked=false;by('route-output').textContent='';
}
function routingControls(ready){
  by('route-check').disabled=by('fast-run').disabled=!ready;
}
by('route-form').addEventListener('submit',event=>{
  event.preventDefault();
  const execution=by('route-location').value;
  if(execution!=='hosted'&&execution!=='local')return;
  return act(async run=>{
    by('route-output').textContent='';
    const cap=await request(run,'/v1/mock/capabilities');
    if(cap?.mode!=='mock-only'||cap.local?.devices!==true)return '当前预览不提供模拟选路。';
    const requires=by('route-recovery').checked?['recovery']:[];
    try{
      const result=await request(run,'/v1/mock/route','POST',{execution,requires});
      if(result?.dispatched!==false||result.plan?.execution!==execution||
        !/^[a-z0-9][a-z0-9-]{0,63}$/.test(result.plan?.agentId))throw Error('route');
      const nodeId=result.plan.nodeId;
      if(nodeId!==undefined&&!/^[a-z0-9][a-z0-9-]{0,63}$/.test(nodeId))throw Error('route');
      by('route-output').textContent=JSON.stringify({execution,agentId:result.plan.agentId,nodeId,dispatched:false},null,2);
      return '已生成模拟计划，没有派发。';
    }catch(error){
      if(error.status===404)return '没有满足条件的 Mock 执行端，没有降级或派发。';
      throw error;
    }
  });
});
by('fast-form').addEventListener('submit',event=>{
  event.preventDefault();
  const text=by('fast-input').value,operation=by('fast-operation').value;
  if(!text||text.length>2000||!['count','trim-lines'].includes(operation))return;
  return act(async run=>{
    by('route-output').textContent='';
    const answer=await request(run,'/v1/mock/fast-text','POST',{v:1,operation,text});
    if(answer?.modelCalled!==false||answer.sandboxAllocated!==false||answer.lane!=='mock-text-only')throw Error('fast');
    const result=answer.result;
    if(operation==='count'){
      const counters=['codePoints','lines','bytes'];
      if(!result||!counters.every(key=>Number.isSafeInteger(result[key])&&result[key]>=0&&result[key]<=8000))throw Error('text');
      by('route-output').textContent=JSON.stringify({codePoints:result.codePoints,lines:result.lines,bytes:result.bytes},null,2);
    }else{
      if(typeof result?.text!=='string'||result.text.length>2000)throw Error('text');
      by('route-output').textContent=result.text;
    }
    by('fast-input').value='';
    return '文本操作完成，没有分配沙盒或调用模型。';
  });
});
`;
