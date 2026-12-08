export const webTaskHostedHtml=`
<section aria-labelledby="hosted-heading"><h2 id="hosted-heading">托管执行演练</h2>
<p>对当前任务演练计划、预约、启动与释放。不会连接 E2B 或分配真实资源。</p>
<button id="hosted-plan" disabled>查看 30 秒只读计划</button>
<button id="hosted-reserve" disabled>确认模拟预约</button>
<button id="hosted-provision" disabled>确认启动模拟资源</button>
<button id="hosted-release" disabled>释放模拟预约</button>
<button id="hosted-seal" disabled>生成加密合成凭据</button>
<button id="hosted-consume" disabled>验证并一次性消费合成凭据</button>
<pre id="hosted-output" aria-label="模拟资源状态"></pre>
<details id="handoff-panel"><summary>模拟浏览器接管演练</summary>
<p>仅记录交接状态，不打开浏览器，不接收网页地址、验证码或登录信息，也不改变任务进度。</p>
<button id="handoff-begin" type="button" disabled>生成模拟接管卡</button>
<button id="handoff-read" type="button" disabled>读取接管状态</button>
<button id="handoff-claim" type="button" disabled>确认接管演练</button>
<button id="handoff-resume" type="button" disabled>确认交还演练</button>
<p id="handoff-status" aria-live="polite"></p></details></section>`;

export const webTaskHostedScript=String.raw`
const hostedPath='/v1/mock/hosted';
let hostedPlan,hostedLease,credentialAvailable=false,credentialState,hostedResourceReady=false,handoff;
function resetHosted(){
  hostedPlan=hostedLease=credentialState=handoff=undefined;credentialAvailable=hostedResourceReady=false;
  by('hosted-output').textContent=by('handoff-status').textContent='';
}
function hostedControls(current){
  const matches=current&&hostedPlan?.taskId===selected?.id,leaseMatches=current&&hostedLease?.taskId===selected?.id;
  const live=current&&!terminal.has(selected.state)&&selected.state!=='cancel_requested';
  by('hosted-plan').disabled=!current;
  by('hosted-reserve').disabled=!(matches&&live&&!hostedLease);
  by('hosted-provision').disabled=!(matches&&live&&hostedLease?.state==='active'&&
    (selected.approval===null||selected.approval==='approved'));
  by('hosted-release').disabled=!(leaseMatches&&hostedLease?.state==='active');
  const proofReady=matches&&live&&hostedLease?.state==='active'&&credentialAvailable&&
    (selected.approval===null||selected.approval==='approved');
  by('hosted-seal').disabled=!(proofReady&&!credentialState);
  by('hosted-consume').disabled=!(proofReady&&credentialState==='sealed');
  const leaseReady=leaseMatches&&live&&hostedResourceReady&&hostedLease?.state==='active';
  by('handoff-read').disabled=!leaseMatches;
  by('handoff-begin').disabled=!(leaseReady&&!handoff);
  by('handoff-claim').disabled=!(leaseReady&&handoff?.state==='pending');
  by('handoff-resume').disabled=!(leaseReady&&handoff?.state==='held');
}
by('hosted-plan').addEventListener('click',()=>{
  const taskId=chosenTask();if(!taskId)return;
  return act(async run=>{
    const cap=await request(run,'/v1/mock/capabilities');
    if(cap?.mode!=='mock-only'||cap.local?.hostedReservations!==true){
      resetHosted();return '当前预览未启用模拟托管。';
    }
    credentialAvailable=cap.local.hostedCredentialRehearsal===true;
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
function leaseView(value,taskId=hostedPlan?.taskId){
  const lease=value.lease;
  if(value.providerStarted!==false||lease?.taskId!==taskId||!uuid.test(lease.id)||
    !['active','expired','released'].includes(lease.state)||lease.mockOnly!==true)throw Error('hosted lease');
  return {id:lease.id,taskId:lease.taskId,state:lease.state,providerStarted:false};
}
by('hosted-reserve').addEventListener('click',()=>{
  if(!hostedPlan||hostedPlan.taskId!==chosenTask()||hostedLease)return;
  return act(async run=>{
    try{hostedLease=leaseView(await request(run,hostedPath+'/leases','POST',{...hostedPlan,approved:true}));}
    catch(error){if(error.status===409)return '未能预约。请核对当前任务和审批与安全里的模拟额度。';throw error;}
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
    hostedResourceReady=resource.state==='ready';
    by('hosted-output').textContent=JSON.stringify({state:resource.state,
      ...(resource.state==='ready'?{resourceId:resource.resourceId}:{}),providerStarted:false},null,2);
    return '已读取模拟资源状态。';
  });
});
by('hosted-release').addEventListener('click',()=>{
  const lease=hostedLease;
  if(!lease||lease.taskId!==chosenTask()||lease.state!=='active')return;
  return act(async run=>{
    hostedLease=leaseView(await request(run,hostedPath+'/leases/'+lease.id+'/release','POST',{}),lease.taskId);
    hostedResourceReady=false;
    if(handoff){handoff={...handoff,state:'ended'};by('handoff-status').textContent='模拟预约已结束，不能继续接管演练。';}
    by('hosted-output').textContent=JSON.stringify(hostedLease,null,2);
    return '模拟预约已不再有效。';
  });
});

function handoffEndpoint(lease){return hostedPath+'/leases/'+lease.id+'/browser-rehearsal';}
function observeHandoff(view,lease,expected){
  if(hostedLease!==lease||chosenTask()!==lease.taskId||view?.mockOnly!==true||view.browserOpened!==false||
    view.credentialsAccepted!==false||!uuid.test(view.id)||(expected&&expected!==view.id)||
    !['pending','held','resumed','ended'].includes(view.state)||!Number.isInteger(view.revision)||
    view.revision<1||view.revision>3||!Number.isSafeInteger(view.expiresAt))throw Error('Mock handoff');
  if(view.state!=='ended'&&['pending','held','resumed'].indexOf(view.state)+1!==view.revision)throw Error('Mock revision');
  if(handoff&&handoff.id===view.id&&view.revision<handoff.revision)throw Error('stale handoff response');
  handoff={id:view.id,state:view.state,revision:view.revision};
  by('handoff-status').textContent={pending:'等待接管演练。',held:'已确认模拟接管，等待交还。',
    resumed:'已确认模拟交还，未改动任务。',ended:'模拟租约或执行资格已结束。'}[view.state];
}
function openInboxHandoff(row){
  if(!token||operation)return;
  return act(async run=>{
    target.value=row.taskId;resetHosted();
    await inspect(run,row.taskId);
    const value=await request(run,hostedPath+'/leases/'+row.leaseId);
    const lease=leaseView(value,row.taskId);
    if(lease.id!==row.leaseId||chosenTask()!==row.taskId)throw Error('Mock handoff lease');
    const card=await request(run,handoffEndpoint(lease));
    if(chosenTask()!==row.taskId||card?.revision<row.revision)throw Error('stale Mock handoff');
    hostedLease=lease;
    try{observeHandoff(card,lease,row.id);}catch(error){resetHosted();throw error;}
    hostedResourceReady=lease.state==='active'&&['pending','held'].includes(handoff.state);
    by('handoff-panel').open=true;showCanvas('hosted',true);
    return hostedResourceReady?'已打开原模拟接管卡；没有申请新预约。':'此接管卡已处理或不再有效。';
  });
}
by('handoff-begin').addEventListener('click',()=>{
  const lease=hostedLease;
  if(!lease||lease.taskId!==chosenTask()||lease.state!=='active'||!hostedResourceReady||handoff)return;
  return act(async run=>{
    observeHandoff(await request(run,handoffEndpoint(lease),'POST',{approved:true}),lease);
    return '已生成接管演练卡，没有打开浏览器。';
  });
});
by('handoff-read').addEventListener('click',()=>{
  const lease=hostedLease;
  if(!lease||lease.taskId!==chosenTask())return;
  return act(async run=>{
    try{observeHandoff(await request(run,handoffEndpoint(lease)),lease,handoff?.id);}
    catch(error){
      if(operation!==run||error.status!==404)throw error;
      by('handoff-status').textContent='没有模拟接管记录。';
    }
    return '已核对模拟接管状态。';
  });
});
for(const [name,action,prior] of [['handoff-claim','claim','pending'],['handoff-resume','resume','held']])
  by(name).addEventListener('click',()=>{
    const lease=hostedLease,card=handoff;
    if(!lease||lease.taskId!==chosenTask()||lease.state!=='active'||!hostedResourceReady||card?.state!==prior)return;
    return act(async run=>{
      const updated=await request(run,handoffEndpoint(lease)+'/decision','POST',{handoffId:card.id,revision:card.revision,action});
      observeHandoff(updated,lease,card.id);
      return '演练状态已更新，没有打开浏览器。';
    });
  });
for(const [name,consume] of [['hosted-seal',false],['hosted-consume',true]])
  by(name).addEventListener('click',()=>{
    if(!credentialAvailable||!hostedPlan||hostedPlan.taskId!==chosenTask()||hostedLease?.state!=='active'||
      !(selected.approval===null||selected.approval==='approved')||(consume?credentialState!=='sealed':credentialState))return;
    return act(async run=>{
      const endpoint=hostedPath+'/leases/'+hostedLease.id+'/credential-rehearsal'+(consume?'/consume':'');
      const result=await request(run,endpoint,'POST',{...hostedPlan,approved:true});
      if(result?.mockOnly!==true||result.providerStarted!==false||!Number.isSafeInteger(result.expiresAt)||
        !['sealed','consuming','verified','review','expired'].includes(result.state))throw Error('credential');
      credentialState=result.state;
      by('hosted-output').textContent=JSON.stringify({credentialState:result.state,providerStarted:false},null,2);
      return '合成凭据演练状态已更新；没有输入、显示或使用真实密钥。';
    });
  });
`;
