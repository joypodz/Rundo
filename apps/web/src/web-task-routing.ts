export const webTaskRoutingHtml=`
<section aria-labelledby="routing-heading"><h2 id="routing-heading">执行选择与短文本</h2>
<form id="route-form" autocomplete="off">
<label for="route-location">模拟运行位置</label>
<select id="route-location"><option value="hosted">托管</option><option value="local">本机设备</option></select>
<label for="route-node">精确模拟节点（选填，仅本机设备）</label>
<input id="route-node" list="route-node-options" maxlength="63" autocomplete="off" placeholder="留空按可用性选择" disabled>
<datalist id="route-node-options"></datalist>
<button type="button" id="route-nodes-read" disabled>列出当前空闲模拟节点</button>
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
  by('route-node').value='';by('route-node-options').textContent='';
}
const routeNodePattern=/^[a-z0-9][a-z0-9-]{0,62}$/;
function localRouteNode(){return by('route-location').value==='local'?by('route-node').value.trim():'';}
function routeBusy(){return Boolean(offerDraft&&!deviceOffer||deviceOffer&&['offered','accepted'].includes(observedOffer));}
function matchesRoutingSelection(){
  return devicePlan&&by('route-location').value==='local'&&localRouteNode()===devicePlan.explicitNode&&
    by('route-recovery').checked===devicePlan.recovery;
}
function routingControls(ready){
  const id=chosenTask(),same=ready&&id&&devicePlan?.taskId===id,unlocked=ready&&!routeBusy();
  by('route-location').disabled=by('route-recovery').disabled=!unlocked;
  by('route-node').disabled=by('route-nodes-read').disabled=!(unlocked&&by('route-location').value==='local');
  by('route-check').disabled=!unlocked||Boolean(localRouteNode()&&!routeNodePattern.test(localRouteNode()));
  by('fast-run').disabled=!ready;
  by('route-offer').disabled=!(same&&matchesRoutingSelection()&&!deviceOffer&&['queued','submitting','running'].includes(selected.state)&&
    (selected.approval===null||selected.approval==='approved'));
  by('route-checkpoints').disabled=!(same&&deviceOffer);
  by('route-revoke').disabled=!(same&&deviceOffer&&['offered','accepted'].includes(observedOffer));
}
for(const field of ['route-location','route-node','route-recovery'])by(field).addEventListener('change',controls);
by('route-node').addEventListener('input',controls);
by('route-nodes-read').addEventListener('click',()=>{
  if(routeBusy()||by('route-location').value!=='local')return;
  return act(async run=>{
    const cap=await request(run,'/v1/mock/capabilities');
    if(cap?.mode!=='mock-only'||cap.local?.deviceOffers!==true)return '当前预览未启用模拟节点选择。';
    const result=await request(run,'/v1/mock/route/nodes');
    if(result?.mockOnly!==true||!Array.isArray(result.nodes)||result.nodes.length>16||
      !result.nodes.every(node=>typeof node==='string'&&routeNodePattern.test(node))||
      new Set(result.nodes).size!==result.nodes.length)throw Error('Mock node choices');
    if(by('route-location').value!=='local')throw Error('stale route');
    const choices=by('route-node-options');choices.textContent='';
    for(const node of result.nodes){const option=document.createElement('option');option.value=node;choices.append(option);}
    return result.nodes.length?'已列出 '+result.nodes.length+' 个空闲模拟节点，未派发。':'暂无空闲模拟节点。';
  });
});
by('route-form').addEventListener('submit',event=>{
  event.preventDefault();
  const execution=by('route-location').value,explicitNode=localRouteNode(),recovery=by('route-recovery').checked;
  if(routeBusy()||execution!=='hosted'&&execution!=='local'||explicitNode&&!routeNodePattern.test(explicitNode))return;
  return act(async run=>{
    forgetMockOffer();by('route-output').textContent='';
    const cap=await request(run,'/v1/mock/capabilities');
    if(cap?.mode!=='mock-only'||cap.local?.devices!==true)return '当前预览不提供模拟选路。';
    const requires=recovery?['recovery']:[];
    try{
      const result=await request(run,'/v1/mock/route','POST',{execution,requires,...(explicitNode?{nodeId:explicitNode}:{})});
      if(result?.dispatched!==false||result.plan?.execution!==execution||
        !/^[a-z0-9][a-z0-9-]{0,63}$/.test(result.plan?.agentId))throw Error('route');
      const nodeId=result.plan.nodeId;
      if(nodeId!==undefined&&!routeNodePattern.test(nodeId)||explicitNode&&nodeId!==explicitNode)throw Error('route');
      const taskId=chosenTask();
      if(execution==='local'&&taskId&&nodeId)devicePlan={taskId,nodeId,explicitNode,recovery};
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
  if(!devicePlan||devicePlan.taskId!==taskId||!matchesRoutingSelection()||deviceOffer||
    !['queued','submitting','running'].includes(selected.state)||
    !(selected.approval===null||selected.approval==='approved'))return;
  return act(async run=>{
    offerDraft??=crypto.randomUUID();
    let offer;
    try{
      const {taskId,nodeId}=devicePlan;
      offer=await request(run,'/v1/mock/device-offers','POST',{v:1,taskId,nodeId,requestId:offerDraft});
    }catch(error){
      if(error.status===404&&operation===run){forgetMockOffer();return '原模拟节点或任务已不可用，未切换到其他节点。';}
      throw error;
    }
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
    by('route-output').textContent=await computeMockText(run,operation,text);
    by('fast-input').value='';
    return '文本操作完成，没有分配沙盒或调用模型。';
  });
});
`;
