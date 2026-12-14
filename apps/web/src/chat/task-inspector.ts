/** Selection lives only in the current authenticated activity pane. Never
 * assign its task to selected, a chat row, the composer, or a live stream. */
export const taskInspectorJs=String.raw`
let inspector;
const facts=$('facts'),reviewBox=$('inspector-review'),resultBox=$('inspector-result');
const inspectorNote=text=>{$('inspector-note').textContent=text;};
function currentInspector(v){
  return !!v&&inspector===v&&same(v.session)&&activities.open&&!v.stop.signal.aborted;
}
function resetInspector(){
  if(inspector){
    clearTimeout(inspector.timer);inspector.stop.abort();
    inspector=undefined;
  }
  facts.replaceChildren();reviewBox.replaceChildren();resultBox.replaceChildren();
  inspectorNote('');$('inspector-refresh').disabled=false;
}
function backToFeed(){
  const v=inspector;
  if(!v)return;
  resetInspector();
  if(v.parent){
    inspectActivity(v.parent.item,$('activity'),v.parent.previous,v);
    return;
  }
  if(!v.fromList||!activityPage){preferredActivity();$('refresh').focus({preventScroll:true});return;}
  if(activityPage.paged)reconcilePagedActivity(v);
  showPane('feed');activityRows.scrollTop=v.top;
  (activityButtons.get(v.id)||$('refresh')).focus({preventScroll:true});
  if(!activityPage.paged)void loadActivity(false,'return');
}
function inspectMessage(row,button){
  if(!button.isConnected||!who||rows.get(row.id)!==row)return;
  if(viewingTask?selected!==row.id:!threadIds.includes(row.id)||row.origin)return;
  inspectActivity(row.origin||{id:row.id,state:row.state,handoff:row.handoff},button);
}
function inspectActivity(item,trigger,parent,previous){
  if(!who||!uuid.test(item.id)||item.source&&(!channelEnabled||threadIds.includes(item.id)))return;
  const fromList=previous?previous.fromList:activities.open&&!$('feed').hidden;
  const top=previous?previous.top:activityRows.scrollTop;
  activityRequest?.abort();activityRequest=undefined;$('more').disabled=false;
  resetInspector();resetProgress();
  // As with a full task switch, a previous direct launch gesture cannot
  // be carried through a different approval context.
  resetSendMode();ui();
  const v=inspector={session:who,id:item.id,item,stop:new AbortController(),fromList,top,parent,
    path:tasks+'/'+item.id,busy:false};
  $('inspector-back').textContent=parent?'‹ 上级任务':fromList&&activityLane!=='overview'?'‹ '+laneNames[activityLane]:'‹ 活动';
  showPane('inspector');startPane(trigger);
  $('overview').scrollTop=0;
  $('inspector-back').focus({preventScroll:true});
  void refreshInspector(v);
}
function inspectRelated(v,task){
  if(!currentInspector(v)||!uuid.test(task.id)||task.id===v.id)return;
  const parent={item:v.item,previous:v.parent};
  inspectActivity(task,$('activity'),parent,v);
}
function matchOrigin(v,source){
  return source?.id===v.id&&source.source===v.item.source&&source.audience===v.item.audience&&
    Object.hasOwn(channelNames,source.source)&&['direct','group'].includes(source.audience)&&
    ['manual','status','answer'].includes(source.mode)&&!(source.audience==='group'&&source.mode==='answer');
}
function planInspector(v){
  clearTimeout(v.timer);
  if(!currentInspector(v)||document.hidden||v.busy)return;
  const live=v.task&&runningStates.has(v.task.state);
  const delay=v.error?3600:live?v.task.attention==='task'?3000:1300:v.receiptUntil>Date.now()?1400:0;
  if(delay)v.timer=setTimeout(()=>void refreshInspector(v),delay);
}
async function refreshInspector(v){
  if(!currentInspector(v)||v.busy||v.reading||document.hidden)return;
  clearTimeout(v.timer);
  const {session,id,item,stop}=v;
  const path=production?receiptFault?'/status':'/overview'+(item.source?'?view=origin':''):'';
  const read=v.reading=new AbortController();
  if(!v.task)inspectorNote('正在读取概览…');
  try{
    const data=await request(session,v.path+path,undefined,4500,AbortSignal.any([stop.signal,read.signal]));
    if(!currentInspector(v)||v.reading!==read)return;
    const task=record(data,id);
    if(item.source?!matchOrigin(v,data.origin):data.origin!==undefined)throw Error('origin');
    if(!production){
      task.attention=task.approval?.state==='pending'?'task':null;
      task.approved=task.approval?.state==='approved';
    }
    const changed=v.version!==JSON.stringify(data)||v.error;
    v.version=JSON.stringify(data);
    if(v.error||!v.task)inspectorNote('');
    v.error=false;v.task=task;v.origin=data.origin;v.delivery=data.delivery;
    if(v.origin&&task.approved&&!runningStates.has(task.state)&&v.origin.mode!=='manual'&&
      (v.delivery===null||v.delivery==='reserved'))v.receiptUntil??=Date.now()+15000;
    else v.receiptUntil=undefined;
    if(changed){
      if(task.attention!=='task'||task.reviewExpired){v.review=undefined;reviewBox.replaceChildren();}
      renderInspector(v);
      if(progressView?.owner===v)syncProgress(progressView);
    }
  }catch(e){
    if(!currentInspector(v)||v.reading!==read)return;
    if(e?.status===401){recover(session,e,'连接已失效。');return;}
    // A revoked origin, expired selection or failed read cannot leave a stale
    // approve button, cached historical output or supplement editor active.
    v.error=true;v.task=v.review=undefined;
    if(progressView?.owner===v){resetProgress();showPane('inspector');}
    facts.replaceChildren();reviewBox.replaceChildren();resultBox.replaceChildren();
    inspectorNote('暂时无法核对这项任务，请刷新或返回活动。');
  }finally{
    if(v.reading===read){v.reading=undefined;planInspector(v);}
  }
}
function inspectorAction(v,parent,label,fn,cls=''){
  const button=action(parent,label,event=>{
    if(!event.isTrusted||!currentInspector(v)||$('inspector').hidden||!button.isConnected||v.busy||v.error)return;
    fn(button);
  },v.busy);
  button.className=cls;
  return button;
}
function elapsedLabel(ms){
  if(!Number.isSafeInteger(ms)||ms<0)return '';
  if(ms<1000)return '用时不到 1 秒';
  const seconds=Math.floor(ms/1000),minutes=Math.floor(seconds/60);
  if(minutes>=60)return '用时 '+Math.floor(minutes/60)+' 小时 '+minutes%60+' 分钟';
  return '用时 '+(minutes?minutes+' 分 ':'')+seconds%60+' 秒';
}
function renderInspector(v){
  const {task,item,id,origin}=v,live=runningStates.has(task.state);
  const row={...task,startApproved:task.approved,origin,delivery:v.delivery,stopping:task.cancellationRequested};
  const header=add(document.createDocumentFragment(),'div',undefined,'task-facts');
  const head=add(header,'div',undefined,'task-heading');
  head.dataset.state=laneOf(row);
  activityGlyph(head,row);
  const meta=add(head,'div');
  const name=activityName(origin||item);
  add(meta,'h3',name);
  const created=task.createdAt||item.createdAt||origin?.createdAt,date=dateLabel(created);
  const status=task.phase==='unconfirmed'?'执行待核对':describeLane(row);
  add(meta,'p',[status,elapsedLabel(task.elapsedMs)].filter(Boolean).join(' · '),'task-state');
  const stamp=[date&&date+' '+activityTime.format(created),name.endsWith('任务 '+id.slice(0,8))?'':id.slice(0,8)].filter(Boolean).join(' · ');
  if(stamp)add(meta,'p',stamp,'sub');
  if(origin){
    const route=add(header,'p',originStatus(row,false),'origin-label');
    route.dataset.review=String(v.delivery==='review'&&!origin.reminderHidden);
    if(v.delivery==='review'&&!receiptFault){
      const hidden=Boolean(origin.reminderHidden),note=add(header,'div',undefined,'reminder');
      add(note,'p',hidden?'仍可在历史中查看。恢复提醒不会重发消息。':'请在原会话核对。收起提醒只会将它移出待办。','sub');
      inspectorAction(v,note,hidden?'恢复提醒':'收起提醒',()=>void changeInspector(v,'/delivery-reminder',
        {source:origin.source,audience:origin.audience,hidden:!hidden}),'quiet-action');
    }
  }else if(live&&!v.review&&!task.reviewExpired){
    const hint=task.cancellationRequested?'已请求停止，等待执行端确认。':task.attention?({
      task:'批准后才会启动。',operation:'执行中有一项操作等你批准。',plan:'计划等待你确认。',read:'请核对本次读取范围。',followup:'有补充说明等待确认。'
    }[task.attention]):task.phase==='unconfirmed'?'请在本机 Agent 核对，不要重复发送。':
      task.state==='queued'?'已批准，正在排队等待启动。':threadIds.includes(id)?'结果会更新在网页原消息下。':'可在这里跟进这项网页任务。';
    if(hint)add(header,'p',hint,'task-hint');
  }
  if(v.review){facts.replaceChildren(header);return;}
  if(task.reviewExpired)add(header,'p','启动申请已过期，无法再批准。','warning');
  if(task.incomplete)add(header,'p','部分回复未能保存，内容不完整。','warning');
  if(!receiptFault&&task.attention==='task'&&!task.reviewExpired)
    inspectorAction(v,header,'核对完整申请',()=>void inspectApproval(v),'primary');
  if(!receiptFault&&task.attention==='operation')operationAction(header,id);
  if(['read','plan'].includes(task.attention))workspaceReview(header,id,task.attention==='read'?'在工作台核对读取 ↗':'在工作台确认计划 ↗');
  // Use only names and the selected target captured on this page at send
  // time. Do not parse historical prompts or tool output to infer sources.
  const local=!origin&&threadIds.includes(id)&&rows.get(id);
  if(local?.inlineReply&&local.workerDisplay?.text&&local.agentReview!==null&&local.acpReview!==null){
    const target=add(header,'div',undefined,'fact-section');
    add(target,'h4','委派给');add(target,'span',local.workerDisplay.text,'fact-pair');
  }
  if(local?.inlineReply&&local.referenceNames?.length){
    const references=add(header,'div',undefined,'fact-section');
    add(references,'h4','本次参考资料 · '+local.referenceNames.length);
    for(const name of local.referenceNames){
      const line=add(references,'div',undefined,'reference');
      line.append($('reference-icon').content.cloneNode(true));
      add(line,'span',name);
    }
  }
  if(!origin&&Array.isArray(task.children)&&task.children.length){
    const branch=add(header,'div',undefined,'fact-section');
    add(branch,'h4','子任务');
    for(const child of task.children){
      if(!uuid.test(child.id)||!Object.hasOwn(labels,child.state))continue;
      const line=inspectorAction(v,branch,'',()=>inspectRelated(v,{id:child.id,child:true}),'fact-pair');
      add(line,'span','子任务 '+child.id.slice(0,8));add(line,'span',labels[child.state]+' ›','sub');
    }
  }
  if(!origin&&Array.isArray(task.files)&&task.files.length){
    const section=add(header,'div',undefined,'fact-section');
    add(section,'h4','本次产物 · '+task.files.length);
    for(const file of task.files){
      if(typeof file.name!=='string'||file.name.length>128||!Number.isSafeInteger(file.bytes)||file.bytes<0)continue;
      const line=add(section,'div',undefined,'fact-pair');
      const label=add(line,'span',file.name);
      if(Number.isInteger(file.accepted)&&file.accepted>0)add(label,'small',' · 已采纳 '+file.accepted+' 份差异','sub');
      add(line,'span',file.bytes<1024?file.bytes+' B':(file.bytes/1024).toFixed(1)+' KB','sub');
    }
    if(Number.isInteger(task.acceptedDiffs)&&task.acceptedDiffs>0)
      add(section,'p','采纳记录只表示已保存快照。写入和发布状态请另行核对。','sub');
    workspaceReview(section,id,'在工作台查看产物 ↗');
  }
  if(!production&&typeof task.summary==='string'&&task.summary)add(header,'p',task.summary.slice(0,1000));
  const tools=add(header,'div',undefined,'inspector-tools');
  if(production&&!receiptFault&&!live&&task.approved){
    const revealed=!!resultBox.childElementCount;
    inspectorAction(v,tools,revealed?'收起回复':'查看 Agent 回复',button=>void inspectResult(v,button),'result-toggle')
      .setAttribute('aria-expanded',String(revealed));
  }
  if(pagedActivity){
    if(!origin&&!task.handoff&&activityInputs&&(task.state==='running'&&!task.cancellationRequested&&task.phase!=='unconfirmed'||
      rowDraft(rows.get(id))))inspectorAction(v,tools,task.attention==='followup'?'核对补充说明':'补充说明',
        ()=>showProgress(remember(id),'inputs',undefined,v)).dataset.progress='inputs';
    inspectorAction(v,tools,'执行记录',()=>showProgress(origin?row:remember(id),'log',undefined,v)).dataset.progress='log';
  }
  if(live&&!task.cancellationRequested&&task.state!=='cancel_requested'&&task.attention!=='task')
    inspectorAction(v,tools,'请求取消',()=>void changeInspector(v,production?'/cancel?view=status':'/cancel',{}),'stop');
  if(task.successor&&uuid.test(task.successor))inspectorAction(v,tools,'查看接班任务',()=>inspectRelated(v,{id:task.successor,handoff:true}));
  if(!v.review){
    const extra=add(header,'div',undefined,'inspector-links');
    const current=viewingTask?selected===id:threadIds.includes(id);
    if(current)inspectorAction(v,extra,viewingTask?'返回完整任务':'定位原消息',()=>{
      closeActivity();const el=Array.from($('thread').querySelectorAll('article')).find(node=>node.dataset.work===id);
      if(el){el.tabIndex=-1;el.focus({preventScroll:true});el.scrollIntoView({block:'nearest'});}
    });
    else inspectorAction(v,extra,'展开完整任务',()=>{
      closeActivity();void open(id,false,origin);
    });
    if(!task.files?.length)workspaceReview(extra,id,'打开工作台 ↗');
  }
  facts.replaceChildren(header);
}
function inspectorBusy(v,busy){
  v.busy=busy;
  if(!currentInspector(v))return;
  $('inspector-refresh').disabled=busy;
  if(busy){
    v.reading?.abort();v.reading=undefined;
    clearTimeout(v.timer);
    for(const button of reviewBox.querySelectorAll('button'))button.disabled=true;
  }else planInspector(v);
}
async function inspectApproval(v){
  if(receiptFault||!currentInspector(v)||v.busy||v.task?.attention!=='task')return;
  const {id,item,session}=v;
  inspectorBusy(v,true);inspectorNote('正在核对申请…');
  try{
    const data=await request(session,v.path+(item.source?'?view=origin':''),undefined,4500,v.stop.signal);
    if(!currentInspector(v)||v.task?.attention!=='task'||receiptFault)return;
    const task=record(data,id);
    if(item.source?(!matchOrigin(v,data.origin)||task.externalRequest?.source!==item.source||
      !task.promptReview||task.promptReview.text!==task.externalRequest.text):task.externalRequest!==undefined)throw Error('source');
    const known=!item.source&&rows.get(id);
    const row={id,state:task.state,expectedAgent:known?.expectedAgent,expectedAcp:known?.expectedAcp,
      workerRevision:known?.workerRevision};
    bindApproval(row,task);
    if(!row.gate)throw Error('approval');
    if(production){
      const until=task.approval.expiresAt;
      if(!Number.isSafeInteger(until)||until<=Date.now()||until>=8.64e15)throw Error('expired');
      row.reviewUntil=until;
    }
    if(!production&&typeof task.text==='string')row.review=task.text;
    v.review=row;inspectorNote('');reviewBox.replaceChildren();
    if(row.agentReview)add(reviewBox,'strong',row.agentReview);
    else if(!row.handoffReview&&task.driverId==='local-acp'&&registry?.primary.label)
      add(reviewBox,'strong','执行目标 · '+registry.primary.label);
    if(row.reviewUntil)add(reviewBox,'p','申请有效至 '+new Date(row.reviewUntil).toLocaleString('zh-CN',{hour12:false}),'sub');
    renderApproval(reviewBox,row,decision=>{
      if(!currentInspector(v)||v.review!==row||v.busy||v.task?.attention!=='task'||receiptFault||
        decision==='approve'&&(row.agentReview===null||row.acpReview===null))return;
      void changeInspector(v,production?'/approval?view=launch-receipt':'/approval',approvalBody(row,decision));
    });
    const dismiss=action(reviewBox,'收起申请',()=>{
      if(!currentInspector(v)||v.busy||v.review!==row)return;
      v.review=undefined;reviewBox.replaceChildren();renderInspector(v);
      facts.querySelector('.primary')?.focus({preventScroll:true});
    });
    dismiss.className='quiet-action';
    reviewBox.querySelector('summary')?.focus({preventScroll:true});
  }catch(e){
    if(!currentInspector(v))return;
    if(e?.status===401){recover(session,e,'连接已失效。');return;}
    inspectorNote(e?.message==='expired'?'启动申请已过期，请刷新状态。':'未能确认当前申请，请刷新核对。没有授予权限。');
  }finally{
    inspectorBusy(v,false);
    if(currentInspector(v)&&v.task)renderInspector(v);
  }
}
async function changeInspector(v,suffix,body){
  const {id,session}=v;
  const local=rows.get(id);
  if(!currentInspector(v)||v.busy||local?.acting||body.decision&&!v.review)return;
  inspectorBusy(v,true);inspectorNote('正在提交…');
  if(local){local.acting=true;paint();}
  try{
    // No automatic retries, even when the acknowledgement is lost. A switch
    // may discard the view, never redirect this write to the new selection.
    await request(session,v.path+suffix,body);
    if(currentInspector(v))inspectorNote(suffix==='/delivery-reminder'?'':body.decision==='approve'?'已记录批准。':
      body.decision?'已记录拒绝。':'已请求停止，等待确认。');
  }catch(e){
    if(e?.status===401){recover(session,e,'连接已失效。');return;}
    if(currentInspector(v))inspectorNote('操作未确认。请核对状态，不会自动重试。');
  }finally{
    if(local)local.acting=false;
    if(same(session)){
      lastHistory=0;
      if(local&&rows.get(id)===local){
        paint();
        if(selected===id){void refreshSelected();followTransition(session,local);}
        else if(local.inlineReply&&threadIds.includes(id)&&inMain(session))refreshEarlier(session,local);
      }
    }
    if(currentInspector(v)){
      v.review=v.version=undefined;reviewBox.replaceChildren();facts.replaceChildren();
      inspectorBusy(v,false);void refreshInspector(v);
    }
  }
}
async function inspectResult(v,button){
  if(!currentInspector(v)||v.busy||receiptFault||!v.task?.approved||runningStates.has(v.task.state))return;
  if(resultBox.childElementCount){
    resultBox.replaceChildren();button.textContent='查看 Agent 回复';button.setAttribute('aria-expanded','false');return;
  }
  inspectorBusy(v,true);inspectorNote('正在读取回复…');
  try{
    const row={id:v.id,after:0,output:'',state:v.task.state,incomplete:v.task.incomplete};
    do{
      const read=()=>request(v.session,v.path+'/output?after='+row.after,undefined,4500,v.stop.signal);
      // Only retry an interrupted read of this already requested page. Never
      // retry a decision or advance to a different cursor without evidence.
      const page=await read().catch(e=>{
        if(!currentInspector(v)||receiptFault||e?.status&&e.status<500)throw e;
        return read();
      });
      if(!currentInspector(v)||receiptFault)return;
      appendChunks(row,row.after,page?.chunks,page?.nextAfter,true);
    }while(row.moreOutput);
    if(row.cursorGap)throw Error('incomplete');
    row.readComplete=true;
    inspectorNote('');
    button.textContent='收起回复';button.setAttribute('aria-expanded','true');
    add(resultBox,'h4','Agent 回复');
    displayOutput(resultBox,row,true);
    resultBox.scrollIntoView({block:'nearest'});
  }catch(e){
    if(!currentInspector(v))return;
    if(e?.status===401){recover(v.session,e,'连接已失效。');return;}
    inspectorNote('暂时无法读取完整回复，请稍后重试。');
  }finally{inspectorBusy(v,false);}
}
$('inspector-back').addEventListener('click',backToFeed);
$('inspector-refresh').addEventListener('click',()=>{
  if(!inspector||inspector.busy)return;
  inspector.review=inspector.version=undefined;
  reviewBox.replaceChildren();resultBox.replaceChildren();inspectorNote('');
  void refreshInspector(inspector);
});
document.addEventListener('visibilitychange',()=>{
  if(!inspector)return;
  if(document.hidden)clearTimeout(inspector.timer);
  else void refreshInspector(inspector);
});
`;
