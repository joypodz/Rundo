export const webPlanCardHtml=`
<section aria-labelledby="plan-heading"><h2 id="plan-heading">模拟分派计划</h2>
<p>先创建草案，再勾选步骤和模拟执行端。确认后只提交本机 Mock 任务；如服务要求，每项仍须单独批准。不会启动真实本机或云端执行端。</p>
<form id="plan-create" autocomplete="off">
<label for="plan-prompt">任务目标</label><textarea id="plan-prompt" maxlength="4000" rows="3" required></textarea>
<button id="plan-new" disabled>生成模拟草案</button></form>
<form id="plan-lookup" autocomplete="off">
<label for="plan-id">计划 ID</label><input id="plan-id" maxlength="36" required>
<button id="plan-load" disabled>查看已保存计划</button></form>
<div id="plan-steps"></div>
<button id="plan-save" disabled>保存步骤调整</button>
<button id="plan-confirm" disabled>确认当前版本并提交 Mock 任务</button>
<button id="plan-open-root" disabled>打开计划主任务和 Worker 树</button>
<pre id="plan-output"></pre></section>`;

export const webPlanCardScript=String.raw`
const planStatus=by('plan-output'),planId=by('plan-id'),planPrompt=by('plan-prompt'),planSteps=by('plan-steps');
const planBase='/v1/mock/web-plans';
const planView=inboxView?globalThis.rundoInboxView.mountPlan(planSteps):null;
let currentPlan,planDraft,planConfirmDraft,planChoices,planDirty=false,planInputs=[];
function clearPlanView(){
  if(planView)planView.clear();else planSteps.textContent='';
}
function clearPlan(){
  currentPlan=planChoices=planDraft=planConfirmDraft=undefined;planDirty=false;planInputs=[];
  planId.value=planPrompt.value=planStatus.textContent='';clearPlanView();
}
function planControls(ready){
  const matching=currentPlan?.id===planId.value.trim(),draft=matching&&currentPlan?.state==='draft';
  by('plan-new').disabled=by('plan-load').disabled=planId.disabled=planPrompt.disabled=!ready;
  for(const [control,available] of planInputs)control.disabled=!(ready&&draft&&available);
  if(planView&&matching&&currentPlan&&planChoices){
    const plan=currentPlan;
    planView.render(plan.steps.map((step,index)=>({
      ...planChoices[index],label:step.label,available:step.available!==false,
    })),Boolean(ready&&draft),(id,patch)=>{
      if(!token||operation||currentPlan!==plan||planId.value.trim()!==plan.id||plan.state!=='draft')return;
      const index=plan.steps.findIndex(step=>step.id===id&&step.available!==false);
      if(index<0)return;
      const next=planChoices[index];
      if(typeof patch.enabled==='boolean'&&next.enabled!==patch.enabled){
        planChoices[index]={...next,enabled:patch.enabled};planDirty=true;
      }else if((patch.node==='local'||patch.node==='cloud')&&next.node!==patch.node){
        planChoices[index]={...next,node:patch.node};planDirty=true;
      }
      controls();
    });
  }
  by('plan-save').disabled=!(ready&&draft&&planDirty&&planChoices?.some(x=>x.enabled));
  by('plan-confirm').disabled=!(ready&&draft&&!planDirty);
  by('plan-open-root').disabled=!(ready&&matching&&currentPlan?.rootTaskId);
}
function showPlan(payload,expected){
  const plan=payload?.plan,expectedIds=['inspect','prepare','check'];
  if(!plan||plan.mockOnly!==true||!uuid.test(plan.id)||(expected&&plan.id!==expected)||
    !Number.isSafeInteger(plan.revision)||plan.revision<1||plan.revision>1000||!digest.test(plan.digest)||
    !['draft','confirmed'].includes(plan.state)||!Array.isArray(plan.steps)||plan.steps.length!==3||
    !plan.steps.every((row,i)=>row?.id===expectedIds[i]&&typeof row.enabled==='boolean'&&
      ['local','cloud'].includes(row.node)&&(row.available===undefined||(row.available===false&&!row.enabled))&&typeof row.label==='string'&&row.label.length<=40)||
    !Array.isArray(plan.tasks)||plan.tasks.length>3||!plan.tasks.every(task=>typeof task==='string'&&uuid.test(task))||
    (plan.rootTaskId!==undefined&&(!uuid.test(plan.rootTaskId)||plan.state!=='confirmed'))||
    (plan.state==='draft'&&plan.tasks.length)||
    (plan.state==='confirmed'&&!(plan.rootTaskId&&plan.tasks.length===0)&&plan.tasks.length!==plan.steps.filter(x=>x.enabled).length))throw Error('plan');
  currentPlan=plan;planId.value=plan.id;planDirty=false;
  planChoices=plan.steps.map(({id,enabled,node})=>({id,enabled,node}));
  planInputs=[];
  if(!planView)planSteps.textContent='';
  if(!planView)for(const [i,step] of plan.steps.entries()){
    const row=document.createElement('p'),check=document.createElement('input'),label=document.createElement('label'),
      fullId='plan-step-'+step.id,node=document.createElement('select');
    const available=step.available!==false;
    check.id=fullId;check.type='checkbox';check.checked=step.enabled;check.disabled=plan.state!=='draft'||!available;
    label.htmlFor=fullId;label.textContent=step.label+(available?'':'（此草案不可用）');
    node.setAttribute('aria-label',step.label+'的模拟执行端');
    for(const [name,text] of [['local','本机模拟'],['cloud','云端模拟']]){
      const choice=document.createElement('option');choice.value=name;choice.textContent=text;node.append(choice);
    }
    node.value=step.node;node.disabled=plan.state!=='draft'||!available;planInputs.push([check,available],[node,available]);
    const changed=()=>{
      if(!available||plan!==currentPlan||operation||planId.value.trim()!==plan.id||plan.state!=='draft')return;
      planChoices[i]={id:step.id,enabled:check.checked,node:node.value};planDirty=true;controls();
    };
    check.addEventListener('change',changed);node.addEventListener('change',changed);
    row.append(check);row.append(label);row.append(node);planSteps.append(row);
  }
  planStatus.textContent=JSON.stringify({id:plan.id,版本:plan.revision,状态:plan.state==='draft'?'草案':
    plan.rootTaskId&&!plan.tasks.length?'已提交主任务，尚未创建 Worker':'已提交 Mock',
    ...(plan.rootTaskId?{主任务:plan.rootTaskId}:{}),任务:plan.tasks},null,2);
}
const planAvailable=async run=>{
  const cap=await request(run,'/v1/mock/capabilities');
  return cap?.mode==='mock-only'&&cap.realProviders===false&&cap.storage==='sqlite'&&cap.driver?.id==='preview-mock'&&cap.local?.children===true;
};
by('plan-create').addEventListener('submit',event=>{
  event.preventDefault();const prompt=planPrompt.value.trim();
  if(!prompt||prompt.length>4000)return;
  return act(async run=>{
    if(!await planAvailable(run))return '此预览不支持模拟分派计划。';
    if(!planDraft||planDraft.prompt!==prompt)planDraft={prompt,requestId:crypto.randomUUID()};
    const result=await request(run,planBase,'POST',planDraft);
    showPlan(result);planDraft=undefined;planPrompt.value='';planConfirmDraft=undefined;
    return currentPlan.state==='draft'?'草案已保存，尚未提交任何任务。':'读取了已经确认过的计划。';
  });
});
function loadPlanById(id){
  if(!uuid.test(id))return;
  return act(async run=>{
    if(!await planAvailable(run))return '此预览不支持模拟分派计划。';
    const result=await request(run,planBase+'/'+id);
    if(planId.value.trim()!==id)throw Error('stale plan selection');
    showPlan(result,id);
    by('plan-id').focus?.();
    return '已读取计划。';
  });
}
by('plan-lookup').addEventListener('submit',event=>{event.preventDefault();return loadPlanById(planId.value.trim());});
function clearStalePlan(){
  if(currentPlan?.id!==planId.value.trim()){
    currentPlan=planChoices=planConfirmDraft=undefined;planDirty=false;planInputs=[];planStatus.textContent='';clearPlanView();
  }
  controls();
}
planId.addEventListener('input',clearStalePlan);
function openInboxPlan(id){planId.value=id;clearStalePlan();return loadPlanById(id);}
by('plan-save').addEventListener('click',()=>{
  const plan=currentPlan;
  if(!planDirty||plan?.state!=='draft'||plan.id!==planId.value.trim()||!planChoices?.some(x=>x.enabled))return;
  return act(async run=>{
    const result=await request(run,planBase+'/'+plan.id+'/edit','POST',{revision:plan.revision,digest:plan.digest,choices:planChoices});
    if(currentPlan!==plan||planId.value.trim()!==plan.id)throw Error('stale plan selection');
    showPlan(result,plan.id);planConfirmDraft=undefined;
    return '调整已保存，尚未提交任何任务。';
  });
});
by('plan-confirm').addEventListener('click',()=>{
  const plan=currentPlan;
  if(!token||operation||planDirty||plan?.state!=='draft'||plan.id!==planId.value.trim()||
    !window.confirm('确认已经查看这个版本？只提交本机 Mock 任务。'))return;
  return act(async run=>{
    if(!planConfirmDraft||planConfirmDraft.digest!==plan.digest)
      planConfirmDraft={revision:plan.revision,digest:plan.digest,requestId:crypto.randomUUID()};
    // The digest is exactly the plan displayed and accepted in the modal.
    const result=await request(run,planBase+'/'+plan.id+'/confirm','POST',planConfirmDraft);
    if(currentPlan!==plan||planId.value.trim()!==plan.id)throw Error('stale plan selection');
    showPlan(result,plan.id);
    return result.plan.rootTaskId?'已提交主任务。主任务开始后才会生成选中的 Mock Worker。':'已提交选中的 Mock 任务；可在 Web 记录中查看。';
  });
});
by('plan-open-root').addEventListener('click',()=>{
  const plan=currentPlan;if(operation||plan?.id!==planId.value.trim()||!plan?.rootTaskId)return;
  target.value=plan.rootTaskId;return view();
});
`;
