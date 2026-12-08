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
<button id="route-recover-status" disabled>核对当前任务已记录的模拟指派</button>
<p id="route-recover-feedback" role="status"></p>
<pre id="route-recover-records" aria-label="当前任务的模拟指派历史"></pre>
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
function clearRecoveredOffer(){
  by('route-recover-feedback').textContent=by('route-recover-records').textContent='';
}
function forgetMockOffer(){devicePlan=deviceOffer=offerDraft=observedOffer=undefined;clearRecoveredOffer();}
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
  by('route-recover-status').disabled=!(ready&&id);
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
const mockOfferLabels={offered:'尚未接收',accepted:'已接收',finished:'设备已报告结束',
  withdrawn:'指派已撤回或不再可用',expired:'指派已过期','lease-ended':'原设备租约已结束，设备续传已挂起'};
function readMockOfferProjection(offer){
  const {events,state,expiresAt}=offer??{};
  if(!Object.hasOwn(mockOfferLabels,state)||!Number.isSafeInteger(expiresAt)||expiresAt<1||
    !Array.isArray(events)||events.length>16||!events.every((e,i)=>e&&e.seq===i+1&&
      ['started','progress','finished','withdrawn'].includes(e.checkpoint)))throw Error('checkpoints');
  return {mockOnly:true,state,expiresAt,events:events.map(({seq,checkpoint})=>({seq,checkpoint}))};
}
by('route-recover-status').addEventListener('click',()=>{
  const id=chosenTask();
  if(!id)return;
  return act(async run=>{
    const feedback=by('route-recover-feedback'),output=by('route-recover-records');
    feedback.textContent='正在核对这次指派…';output.textContent='';
    const current=()=>operation===run&&!run.signal.aborted&&chosenTask()===id;
    try{
      const cap=await request(run,'/v1/mock/capabilities');
      if(!current())throw Error('stale');
      if(cap?.mode!=='mock-only'||cap.realProviders!==false||cap.local?.deviceOffers!==true){
        feedback.textContent='当前预览不提供模拟指派记录。';
        return feedback.textContent;
      }
      const result=await request(run,path(id)+'/mock-device-offers');
      if(!current()||result?.mockOnly!==true||result.taskId!==id||typeof result.hasMore!=='boolean'||
        !Array.isArray(result.offers)||result.offers.length>8||result.hasMore&&result.offers.length!==8)
        throw Error('stale offer');
      if(!result.offers.length){
        feedback.textContent='当前任务没有模拟指派记录。';
        return feedback.textContent;
      }
      const projections=result.offers.map(readMockOfferProjection);
      output.textContent=projections.map(({state,events},index)=>
        (index+1)+' · '+mockOfferLabels[state]+'（'+events.length+' 条检查点）').join('\n');
      feedback.textContent=(result.hasMore?'仅显示到期时间靠后的 8 条。':'按到期时间倒序显示。')+
        '设备状态不是任务终态，未重新派发。';
      return feedback.textContent;
    }catch(error){
      if(operation===run&&chosenTask()===id)feedback.textContent='无法核实设备状态。未重派，也未更改任务。';
      throw error;
    }
  });
});
by('route-checkpoints').addEventListener('click',()=>{
  const taskId=chosenTask();
  if(!deviceOffer||devicePlan?.taskId!==taskId)return;
  return act(async run=>{
    const result=await request(run,'/v1/mock/device-offers/'+deviceOffer+'/events');
    if(result?.mockOnly!==true)throw Error('checkpoints');
    const projection=readMockOfferProjection(result);
    observedOffer=projection.state;
    by('route-output').textContent=JSON.stringify(projection,null,2);
    return 'Mock 指派：'+mockOfferLabels[projection.state]+'。这不是任务执行结果。';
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
