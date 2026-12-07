export const webTaskHostedHtml=`
<section aria-labelledby="hosted-heading"><h2 id="hosted-heading">托管执行演练</h2>
<p>对当前任务演练计划、预约、启动与释放。不会连接 E2B 或分配真实资源。</p>
<button id="hosted-plan" disabled>查看 30 秒只读计划</button>
<button id="hosted-reserve" disabled>确认模拟预约</button>
<button id="hosted-provision" disabled>确认启动模拟资源</button>
<button id="hosted-release" disabled>释放模拟预约</button>
<pre id="hosted-output" aria-label="模拟资源状态"></pre></section>`;

export const webTaskHostedScript=String.raw`
const hostedPath='/v1/mock/hosted';
let hostedPlan,hostedLease;
function resetHosted(){
  hostedPlan=hostedLease=undefined;by('hosted-output').textContent='';
}
function hostedControls(current){
  const matches=current&&hostedPlan?.taskId===selected?.id;
  const live=current&&!terminal.has(selected.state)&&selected.state!=='cancel_requested';
  by('hosted-plan').disabled=!current;
  by('hosted-reserve').disabled=!(matches&&live&&!hostedLease);
  by('hosted-provision').disabled=!(matches&&live&&hostedLease?.state==='active'&&
    (selected.approval===null||selected.approval==='approved'));
  by('hosted-release').disabled=!(matches&&hostedLease?.state==='active');
}
by('hosted-plan').addEventListener('click',()=>{
  const taskId=chosenTask();if(!taskId)return;
  return act(async run=>{
    const cap=await request(run,'/v1/mock/capabilities');
    if(cap?.mode!=='mock-only'||cap.local?.hostedReservations!==true){
      resetHosted();return '当前预览未启用模拟托管。';
    }
    const value=await request(run,hostedPath+'/plans','POST',{taskId,seconds:30});
    const plan=value.plan;
    if(value.mockOnly!==true||value.providerStarted!==false||plan?.taskId!==taskId||plan.mode!=='readonly'||
      plan.seconds!==30||plan.network!=='none'||plan.credentials!=='none'||!digest.test(plan.actionDigest))
      throw Error('hosted plan');
    hostedPlan={taskId,seconds:30,actionDigest:plan.actionDigest};
    by('hosted-output').textContent=JSON.stringify({mode:plan.mode,seconds:plan.seconds,network:plan.network,providerStarted:false},null,2);
    return '只读计划已生成，尚未预约。';
  });
});
function leaseView(value){
  const lease=value.lease;
  if(value.providerStarted!==false||lease?.taskId!==hostedPlan.taskId||!uuid.test(lease.id)||
    !['active','expired','released'].includes(lease.state)||lease.mockOnly!==true)throw Error('hosted lease');
  return {id:lease.id,taskId:lease.taskId,state:lease.state,providerStarted:false};
}
by('hosted-reserve').addEventListener('click',()=>{
  if(!hostedPlan||hostedPlan.taskId!==chosenTask()||hostedLease)return;
  return act(async run=>{
    hostedLease=leaseView(await request(run,hostedPath+'/leases','POST',{...hostedPlan,approved:true}));
    by('hosted-output').textContent=JSON.stringify(hostedLease,null,2);
    return '已记录模拟预约，没有启动真实资源。';
  });
});
by('hosted-provision').addEventListener('click',()=>{
  if(!hostedPlan||hostedPlan.taskId!==chosenTask()||hostedLease?.state!=='active'||
    !(selected.approval===null||selected.approval==='approved'))return;
  return act(async run=>{
    const result=await request(run,hostedPath+'/leases/'+hostedLease.id+'/provision','POST',{...hostedPlan,approved:true});
    const resource=result.resource;
    if(result.providerStarted!==false||result.mockOnly!==true||
      !['starting','ready','review'].includes(resource?.state)||
      (resource.state==='ready'&&!/^fixture_[a-z0-9-]{3,90}$/.test(resource.resourceId)))throw Error('resource');
    by('hosted-output').textContent=JSON.stringify({state:resource.state,
      ...(resource.state==='ready'?{resourceId:resource.resourceId}:{}),providerStarted:false},null,2);
    return '已读取模拟资源状态。';
  });
});
by('hosted-release').addEventListener('click',()=>{
  if(!hostedPlan||hostedPlan.taskId!==chosenTask()||hostedLease?.state!=='active')return;
  return act(async run=>{
    hostedLease=leaseView(await request(run,hostedPath+'/leases/'+hostedLease.id+'/release','POST',{}));
    by('hosted-output').textContent=JSON.stringify(hostedLease,null,2);
    return '模拟预约已不再有效。';
  });
});
`;
