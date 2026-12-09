// Shared by the Workspace and chat assets. Text from the old session is shown as data, never HTML.
export const openManualHandoffJs=String.raw`async function openManualHandoff(request,active,openSuccessor){
  const dialog=document.createElement('dialog');
  dialog.setAttribute('aria-label','发起 Agent 接班');
  const add=(tag,text,parent=dialog)=>{
    const element=document.createElement(tag);
    if(text)element.textContent=text;
    parent.append(element);
    return element;
  };
  const makeButton=(label,parent=dialog)=>{
    const element=add('button',label,parent);element.type='button';return element;
  };
  add('h2','发起 Agent 接班');
  add('p','仅能为已确认退出的任务发起接班。保存后还须批准执行。');
  const targetLabel=add('label','接班 Agent');const target=add('select','',targetLabel);
  const instructionLabel=add('label','给新 Agent 的指令');
  const instruction=add('textarea','',instructionLabel);instruction.maxLength=3000;instruction.rows=4;
  const attachments=add('fieldset');attachments.hidden=true;
  add('legend','可附加最多 3 项产物引用，不发送正文',attachments);
  const checks=[];
  const preview=makeButton('预览接班');
  const section=add('section');section.hidden=true;
  const targetSummary=add('p','',section),instructions=add('pre','',section),context=add('pre','',section),references=add('p','',section);
  const submit=makeButton('创建待审批接班任务',section),close=makeButton('关闭');
  const status=add('p','正在检查可接班的 Agent…');status.setAttribute('role','status');
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const roles={read:'只读','approved-writes':'仅已批准写入',unrestricted:'与原 Agent 相同的主机访问，不是沙盒'};
  let draft,busy=true;
  const live=()=>dialog.open&&active();
  function update(){
    const disabled=busy||!target.options.length;target.disabled=instruction.disabled=preview.disabled=disabled;
    for(const item of checks)item.disabled=disabled;
  }
  function reset(){draft=undefined;section.hidden=true;}
  target.addEventListener('change',reset);instruction.addEventListener('input',reset);
  close.addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  document.body.append(dialog);dialog.showModal();update();
  try{
    const result=await request('/handoff-options');
    if(!live())return dialog.close();
    if(!Array.isArray(result?.targets)||result.targets.length>8)throw Error();
    for(const choice of result.targets){
      if(!choice||typeof choice.id!=='string'||typeof choice.label!=='string')continue;
      const option=add('option',choice.label,target);option.value=choice.id;
    }
    if(Array.isArray(result.artifacts)&&result.artifacts.length<=16){
      for(const item of result.artifacts){
        if(!uuid.test(item?.id??'')||typeof item.name!=='string')continue;
        const label=add('label','',attachments),check=add('input','',label);
        check.type='checkbox';check.value=item.id;label.append(document.createTextNode(item.name));
        checks.push(check);check.addEventListener('change',reset);add('br','',attachments);
      }
      attachments.hidden=!checks.length;
    }
    status.textContent=target.options.length?'选择目标并填写新指令。':'原任务尚未确认退出，或没有可用的接班 Agent。';
  }catch{if(live())status.textContent='无法核对接班 Agent。';}
  finally{busy=false;update();}
  preview.addEventListener('click',async()=>{
    if(!live()||busy||!target.value||!instruction.value.trim())return;
    reset();
    const artifactIds=checks.filter(item=>item.checked).map(item=>item.value);
    if(artifactIds.length>3){status.textContent='最多选择 3 项产物引用。';return;}
    busy=true;update();status.textContent='正在生成接班预览…';
    try{
      const {review}=await request('/handoff/preview',{targetAgentId:target.value,nextInstruction:instruction.value,artifactIds});
      if(!live())return dialog.close();
      if(!review||!uuid.test(review.id)||!/^[a-f0-9]{64}$/.test(review.digest)||!Object.hasOwn(roles,review.access))throw Error();
      draft=review;
      targetSummary.textContent='接班 Agent：'+review.target+' · '+roles[review.access];
      instructions.textContent='新指令：\n'+review.instruction;
      context.textContent='已确认的原任务摘要（仅作参考）：\n'+(review.summary||'无');
      references.textContent='产物引用：'+(Array.isArray(review.artifacts)&&review.artifacts.length?review.artifacts.join('、'):'无');
      section.hidden=false;status.textContent='核对后可以创建待审批任务。此步骤不启动 Agent。';
    }catch{if(live())status.textContent='预览未确认。请检查原任务是否已退出，以及目标是否可用。';}
    finally{busy=false;update();}
  });
  submit.addEventListener('click',async()=>{
    if(!live()||busy||!draft)return;
    const pending=draft,{id,digest}=pending;
    reset();busy=true;update();status.textContent='正在提交接班任务…';
    try{
      const result=await request('/handoff/submit',{id,digest});
      if(!live())return dialog.close();
      if(!uuid.test(result?.taskId??''))throw Error();
      dialog.close();openSuccessor(result.taskId);
    }catch{
      if(live()){
        draft=pending;section.hidden=false;
        status.textContent='接班未确认，不会自动重试。可核对原任务，或再次提交同一预览。';
      }
    }
    finally{busy=false;update();}
  });
}`;
