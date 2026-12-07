export const webTaskRoutingHtml=`
<section aria-labelledby="routing-heading"><h2 id="routing-heading">执行选择与短文本</h2>
<form id="route-form" autocomplete="off">
<label for="route-location">模拟运行位置</label>
<select id="route-location"><option value="hosted">托管</option><option value="local">本机设备</option></select>
<label><input id="route-recovery" type="checkbox">要求支持恢复</label>
<button id="route-check" type="submit" disabled>查看模拟执行计划</button>
</form>
<button id="route-offer" disabled>发布当前任务的模拟指派</button>
<button id="route-checkpoints" disabled>读取模拟设备检查点</button>
<button id="route-revoke" disabled>撤回模拟指派</button>
<p>模拟指派只传任务标识；接收设备不会执行真实任务。</p>
<form id="fast-form" autocomplete="off">
<label for="fast-input">短文本（不调用模型）</label><textarea id="fast-input" rows="2" required maxlength="2000"></textarea>
<label for="fast-operation">操作</label>
<select id="fast-operation"><option value="count">字数、行数和字节数</option><option value="trim-lines">删除行尾空白</option></select>
<button id="fast-run" type="submit" disabled>运行文本操作</button></form>
<pre id="route-output" aria-label="模拟执行计划或短文本结果"></pre></section>`;

export const webTaskRoutingScript=String.raw`
let devicePlan,deviceOffer,offerDraft,observedOffer;
function forgetMockOffer(){devicePlan=deviceOffer=offerDraft=observedOffer=undefined;}
function resetRouting(){
  forgetMockOffer();
  by('fast-input').value='';by('fast-operation').value='count';by('route-location').value='hosted';
  by('route-recovery').checked=false;by('route-output').textContent='';
}
function routingControls(ready){
  const id=chosenTask(),same=ready&&id&&devicePlan?.taskId===id;
  by('route-check').disabled=by('fast-run').disabled=!ready;
  by('route-offer').disabled=!(same&&!deviceOffer&&['queued','submitting','running'].includes(selected.state)&&
    (selected.approval===null||selected.approval==='approved'));
  by('route-checkpoints').disabled=!(same&&deviceOffer);
  by('route-revoke').disabled=!(same&&deviceOffer&&['offered','accepted'].includes(observedOffer));
}
by('route-form').addEventListener('submit',event=>{
  event.preventDefault();
  const execution=by('route-location').value;
  if(execution!=='hosted'&&execution!=='local')return;
  return act(async run=>{
    forgetMockOffer();by('route-output').textContent='';
    const cap=await request(run,'/v1/mock/capabilities');
    if(cap?.mode!=='mock-only'||cap.local?.devices!==true)return '当前预览不提供模拟选路。';
    const requires=by('route-recovery').checked?['recovery']:[];
    try{
      const result=await request(run,'/v1/mock/route','POST',{execution,requires});
      if(result?.dispatched!==false||result.plan?.execution!==execution||
        !/^[a-z0-9][a-z0-9-]{0,63}$/.test(result.plan?.agentId))throw Error('route');
      const nodeId=result.plan.nodeId;
      if(nodeId!==undefined&&!/^[a-z0-9][a-z0-9-]{0,63}$/.test(nodeId))throw Error('route');
      const taskId=chosenTask();
      if(execution==='local'&&taskId&&nodeId)devicePlan={taskId,nodeId};
      by('route-output').textContent=JSON.stringify({execution,agentId:result.plan.agentId,nodeId,dispatched:false},null,2);
      return '已生成模拟计划，没有派发。';
    }catch(error){
      if(error.status===404)return '没有满足条件的 Mock 执行端，没有降级或派发。';
      throw error;
    }
  });
});
by('route-offer').addEventListener('click',()=>{
  const taskId=chosenTask();
  if(!devicePlan||devicePlan.taskId!==taskId||deviceOffer||
    !['queued','submitting','running'].includes(selected.state)||
    !(selected.approval===null||selected.approval==='approved'))return;
  return act(async run=>{
    offerDraft??=crypto.randomUUID();
    const offer=await request(run,'/v1/mock/device-offers','POST',{v:1,...devicePlan,requestId:offerDraft});
    if(!uuid.test(offer?.id)||!Number.isSafeInteger(offer.expiresAt)||typeof offer.duplicate!=='boolean')throw Error('offer');
    deviceOffer=offer.id;observedOffer='offered';
    by('route-output').textContent=JSON.stringify({mockOnly:true,offerId:offer.id,acceptedByDevice:false},null,2);
    return '已发布模拟指派，设备尚未确认接收。';
  });
});
by('route-checkpoints').addEventListener('click',()=>{
  const taskId=chosenTask();
  if(!deviceOffer||devicePlan?.taskId!==taskId)return;
  return act(async run=>{
    const {mockOnly,events,state,expiresAt}=await request(run,'/v1/mock/device-offers/'+deviceOffer+'/events');
    const label={offered:'尚未接收',accepted:'已接收',finished:'设备已报告结束',withdrawn:'已撤回',expired:'指派已过期','lease-ended':'原设备租约已结束'};
    if(mockOnly!==true||!Object.hasOwn(label,state)||!Number.isSafeInteger(expiresAt)||!Array.isArray(events)||events.length>16||!events.every((e,i)=>e&&e.seq===i+1&&
      ['started','progress','finished','withdrawn'].includes(e.checkpoint)))throw Error('checkpoints');
    observedOffer=state;
    by('route-output').textContent=JSON.stringify({mockOnly:true,state,expiresAt,events:events.map(({seq,checkpoint})=>({seq,checkpoint}))},null,2);
    return 'Mock 指派：'+label[state]+'。这不是任务执行结果。';
  });
});
by('route-revoke').addEventListener('click',()=>{
  const taskId=chosenTask(),id=deviceOffer;
  if(!token||operation||!id||devicePlan?.taskId!==taskId||!['offered','accepted'].includes(observedOffer)||
    !window.confirm('只撤回这份设备 Mock 指派，不取消原任务。继续吗？'))return;
  return act(async run=>{
    const result=await request(run,'/v1/mock/device-offers/'+id+'/revoke','POST');
    if(result?.mockOnly!==true||result.offerId!==id||typeof result.duplicate!=='boolean')throw Error('revoke');
    observedOffer='withdrawn';
    by('route-output').textContent=JSON.stringify({mockOnly:true,offerId:id,state:'withdrawn',taskCancelled:false},null,2);
    return '已撤回模拟指派。原任务未取消。';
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
