/** Render only the current conversation. All historical reads and all approval
 * decisions go through the host session, never through message markup. */
export const threadJs=String.raw`
const localPhases={
  connection:'正在连接本机 Agent…',
  authentication:'正在确认登录状态…',
  session:'正在建立会话…',
  title:'正在确认 Codex 会话…',
  sending:'正在等待 Agent 接收消息…',
  'awaiting-output':'Codex 已接收消息，正在等待回复…',
  retrying:'Codex 正在重试连接，消息已接收，请勿重复发送。',
  unconfirmed:'未能确认发送或执行结果。请在本机 Agent 核对，不要重复发送。'
};
function phaseText(row){
  if(receiptFault&&runningStates.has(row.state))return '最后确认的状态为「'+labels[row.state]+'」，后续记录可能不完整。';
  if(row.unsent)return '启动未完成';
  if(row.state==='running'&&row.phase==='unconfirmed')return 'Agent 已接收消息，后续结果待核对。请在本机 Agent 查看，请勿重复发送。';
  if(row.phase==='unconfirmed')return localPhases.unconfirmed;
  if(row.state==='running'&&(row.phase==='retrying'||row.phase==='awaiting-output'&&!row.output))return localPhases[row.phase];
  if(row.state==='queued'&&row.startApproved&&!row.planPending&&!row.summary)return '已批准，正在排队等待启动。';
  if(row.state==='submitting'){
    const phase=Object.hasOwn(localPhases,row.phase)?localPhases[row.phase]:statusText.submitting;
    return row.slowStart?phase+' 启动用时较长，尚未收到回执，请勿重复发送。':phase;
  }
  return row.gate?'正在等待你确认执行。':row.planPending?'启动已批准，仍需确认计划。':statusText[row.state];
}
function restoreUnsent(reply,row){
  const session=who;
  const current=()=>session&&same(session)&&!receiptFault&&selected===row.id&&rows.get(row.id)===row&&row.unsent&&reply.isConnected;
  const bar=add(reply,'div',undefined,'task-buttons recover-start');
  if(row.inlineReply&&row.text)action(bar,'带回输入框',()=>{
    if(!current())return;
    if(!canFill()){showStatus('请先处理当前草稿或核对上次提交，输入框已保留。');return;}
    markPreparedDraft();resetDestination();$('message').value=row.text;ui();$('message').focus();
    showStatus('已带回原文，请检查执行体后重新发送。',{id:row.id,kind:'quote'});
  });
  if(!row.agentReview&&!row.expectedAgent&&row.agentReview!==null){
    let note;
    const check=action(bar,'检查连接',async()=>{
      if(!current()||check.disabled)return;
      note??=add(reply,'p','','sub');note.setAttribute('role','status');
      note.textContent='正在检查默认 Agent 的连接，不发送消息…';
      check.disabled=true;
      try{
        const info=await request(session,tasks+'/agent-readiness',{},5500);
        if(!current())return;
        const signed=info.authentication==='authenticated'||info.authentication==='not_required';
        note.textContent=info.handshake!=='confirmed'?'未确认握手，请检查本机 Agent 及适配器版本。':
          info.authentication==='unauthenticated'?'本机 Agent 要求登录，请完成登录后重新检查。':
          signed?'握手与认证已确认。尚未验证模型能否回复。':'握手正常，仍未能确认登录状态。';
      }catch{if(current())note.textContent='连接检查未完成，请在对话设置中检查执行体。';}
      finally{if(current())check.disabled=false;}
    });
  }
}
function renderApproval(reply,row,submit,sameReview,oldOpen,oldScroll){
  const gate=row.gate;
  if(row.review){
    const review=add(reply,'details',undefined,'approval');review.open=sameReview?oldOpen??true:true;
    add(review,'summary','将发送给 Agent 的完整内容');const full=add(review,'pre',row.review);if(sameReview&&oldScroll)full.scrollTop=oldScroll;
    if(row.agentReview===null)add(review,'p','执行体无法核对，不能批准。');
    if(row.acpReview!==''&&row.acpReview!==undefined)add(review,'p',row.acpReview??'无法核对固定模型，不可批准。');
    if(row.handoffReview){
      const value=row.handoffReview,access={read:'只读','approved-writes':'仅已批准写入',unrestricted:'不受限'};
      if(value.repeatedFailureReview===true)add(review,'p','原任务和已审批重试均已失败并退出。备用 Agent 等待单独审批，尚未启动。');
      if(value.automaticProviderReview===true)add(review,'p','原 Agent 确认限流。Rundo 已准备接班，尚未启动。');
      add(review,'p','接班 Agent：'+value.target+' · '+(access[value.access]??'权限未确认'));
      add(review,'p','参考摘要（不是指令）：');
      add(review,'pre',value.summary);
      add(review,'p','产物引用：'+value.artifactCount+' 项（不发送文件正文）');
    }
  }
  const bar=add(reply,'div',undefined,'actions');
  const send=(event,decision)=>{
    if(!event.isTrusted||!bar.isConnected||!reply.contains(bar)||row.acting||receiptFault||
      row.gate?.approvalId!==gate.approvalId||row.gate?.actionDigest!==gate.actionDigest||
      production&&(!row.review||reply.querySelector('details.approval pre')?.textContent!==row.review))return;
    if(row.reviewUntil!==undefined&&Date.now()>=row.reviewUntil){
      for(const button of bar.querySelectorAll('button'))button.disabled=true;
      add(bar,'span','申请已过期，未提交决定。','sub');return;
    }
    submit(decision);
  };
  const confirm=action(bar,row.fullAccess?'确认完全访问并执行':'批准执行',event=>send(event,'approve'),
    receiptFault||row.acting||row.acpReview===null||row.agentReview===null);
  if(row.fullAccess)confirm.className='confirm-full';
  action(bar,'拒绝',event=>send(event,'reject'),receiptFault||row.acting);
}
function paint(){
  syncShell();noticeEarlier();
  const row=selected&&rows.get(selected);
  const visibleTalks=viewingTask?[]:inputTimeline();
  const hasMessages=Boolean(row||visibleTalks.length);
  $('welcome').hidden=hasMessages||!$('outgoing').hidden;$('thread').hidden=!hasMessages;
  const prior=viewingTask?[]:threadIds.filter(id=>id!==selected).map(id=>rows.get(id)).filter(Boolean);
  const signature=JSON.stringify([viewingTask,visibleTalks,prior.map(item=>[item.id,item.text,item.state,item.phase,item.unsent,item.slowStart,item.summary,item.inlineReply,item.readComplete,item.agentReview,item.operationPending,item.incomplete,item.cursorGap,!!item.output]),row?.id,row?.text,row?.state,row?.phase,row?.origin,row?.delivery,row?.requestText,row?.unsent,row?.slowStart,row?.planPending,row?.cursorGap,row?.stopping,row?.handoff,row?.summary,row?.gate,row?.review,row?.agentReview,row?.operationPending,row?.acpReview,row?.inlineReply,row?.manualHandoff,row?.handoffNext,row?.handoffReview,row?.revealed,row?.readComplete,row?.incomplete,row?.acting,row?.availability,row?.loaded,row?.rollbackReview,row?.opinion]);
  if(signature===viewSignature)return;
  const changed=paint.last!==selected||paint.index!==talkIndex||paint.detail!==viewingTask;
  const restore=!changed&&row&&readingPosition([...prior,row]);
  const pinned=!restore&&(changed||stickToEnd());
  paint.last=selected;paint.index=talkIndex;paint.detail=viewingTask;
  const oldReview=$('thread').querySelector('details.approval');
  const oldOpen=oldReview?.open,oldScroll=oldReview?.querySelector('pre')?.scrollTop;
  const sameReview=paint.lastGate&&paint.lastGate===row?.gate?.actionDigest;
  paint.lastGate=row?.gate?.actionDigest;
  for(const item of rows.values()){item.liveText=undefined;item.parts=undefined;}
  if(!viewingTask&&row)for(const item of [...prior,row])item.parts=replyParts(item);
  viewSignature=signature;$('thread').replaceChildren();
  let next=0;
  const renderTalks=until=>{
    while(next<visibleTalks.length&&visibleTalks[next].index<=until){
      const talk=visibleTalks[next++],card=add($('thread'),'article',undefined,'exchange');
      if(talk.task){renderChatInput(card,talk);continue;}
      const user=add(card,'div',undefined,'bubble you');add(user,'strong','你');const question=add(user,'p',talk.question);
      const assistant=add(card,'div',undefined,'bubble agent local-reply');
      if(talk.model)add(assistant,'strong','模型 · '+talk.model);
      const pending=talk.pending||talk.checkingInbox;
      const answer=add(assistant,'p',talk.answer,pending?'working':undefined);
      if(pending)answer.setAttribute('role','status');
      if(talk.activity&&(!talk.activity.im||channelEnabled)){
        const label=talk.activity.im?'查看'+(channelNames[talk.activity.source]||'渠道')+'任务':{attention:'查看待办',running:'查看进行中的任务',history:'查看历史任务'}[talk.activity.lane];
        action(assistant,label,()=>{if(talks.includes(talk)&&who)showActivity(talk.activity.lane,talk.activity.im,talk.activity.source);}).className='quick-activity';
      }
      if(talk.model&&registry&&!talk.pending&&!talk.reusable){
        const delegate=action(assistant,'交办这个问题',()=>{
          if(!editableComposer()||!talks.includes(talk)||!canFill()||attachments.length){
            showStatus('请先处理现有草稿，再交办这个问题。');return;
          }
          // Only the owner's original question can become an editable draft.
          startSingleTask();markPreparedDraft();$('message').value=talk.question;
          ui();$('message').focus();
        });
        delegate.className='quiet-action';
      }
      if(talk.reusable){
        const button=action(assistant,'带回输入框',()=>{
          // Restoring local text is not delegation. Never replace an unconfirmed request or an edited draft.
          if(!who||!talks.includes(talk))return;
          if(sending||draft||checking||pendingId){showStatus('请先核对当前委派，再带入这个问题。未改动输入框。');return;}
          const input=$('message');
          if(input.value!==''&&input.value!==talk.reusable){
            showStatus('输入框已有草稿，已保留。请先处理当前草稿，等输入框清空后再带入这个问题。');
          }else{
            markPreparedDraft();input.value=talk.reusable;
            resetDestination();ui();
            showStatus('原问题已带入，尚未提交。可以编辑后再发送。');
          }
          input.focus();
        });
        question.id='chat-question-'+talk.index;button.setAttribute('aria-describedby',question.id);
        button.setAttribute('aria-controls','chat-message');
      }
    }
  };
  if(!row){renderTalks(Infinity);if(pinned)anchorEnd();return;}
  for(const earlier of prior){
    renderTalks(earlier.afterTalk??0);
    const old=add($('thread'),'article',undefined,'exchange');
    old.dataset.work=earlier.id;
    if(earlier.text){const user=add(old,'div',undefined,'bubble you');add(user,'strong','你');add(user,'p',earlier.text);}
    const done=earlier.state==='succeeded'&&earlier.inlineReply&&earlier.output&&earlier.readComplete&&!earlier.summary;
    const agent=add(old,'div',undefined,done?'bubble agent prior':'bubble agent');
    if(earlier.operationPending&&!receiptFault)operationAction(agent,earlier.id);
    add(agent,'span','Agent','sr');
    if(earlier.inlineReply)displayOutput(agent,earlier);
    if(!earlier.output||earlier.summary||earlier.phase==='unconfirmed'||earlier.phase==='retrying')
      add(agent,'p',earlier.summary||phaseText(earlier));
    const jump=action(agent,done?'':'任务概览 ›',()=>inspectMessage(earlier,jump));
    if(routingEnabled&&workMode(earlier)==='follow'){
      const pin=action(agent,'继续这件事',()=>{if(pin.isConnected)pinWork(earlier);});
      pin.className='pin-work';pin.setAttribute('aria-controls','chat-message');
    }
    if(done){
      jump.title='查看任务概览';jump.setAttribute('aria-label',jump.title);
      jump.className='icon-button open-prior';
      jump.append($('more-icon').content.cloneNode(true));
    }
  }
  renderTalks(row.afterTalk??0);
  const exchange=add($('thread'),'article',undefined,'exchange');
  exchange.dataset.work=row.id;
  exchange.id='chat-current';exchange.tabIndex=-1;
  if(row.origin&&row.requestText&&!row.gate){
    const original=add(exchange,'div',undefined,'bubble you');
    add(original,'strong',channelName(row.origin));add(original,'p',row.requestText);
  }else if(row.text){
    const bubble=add(exchange,'div',undefined,'bubble you');add(bubble,'strong','你');add(bubble,'p',row.text);
  }
  const reply=add(exchange,'div',undefined,'bubble agent');
  if(row.origin){
    const route=add(reply,'div',originStatus(row),'origin-label');
    route.dataset.review=String(row.delivery==='review');
    route.setAttribute('role','status');
  }
  const complete=row.loaded&&row.state==='succeeded';
  const header=complete?add(reply,'div',undefined,'reply-heading'):reply;
  if(row.agentReview&&(row.gate||viewingTask))add(header,'strong',row.agentReview);
  else add(header,'span','Agent','sr');
  const state=row.loaded?phaseText(row):row.inlineReply?'Rundo 已收到，正在核对状态…':'正在读取这条任务…';
  const stopState=row.phase==='unconfirmed'?'已记录停止请求，执行结果仍待核对。':'已请求停止，正在等待执行端确认。';
  add(header,'p',row.stopping?stopState:state,(['running','submitting'].includes(row.state)&&row.phase!=='unconfirmed')?'working':undefined).setAttribute('role','status');
  if(row.availability==='no_executor'||row.availability==='unknown')
    add(reply,'p','接单时尚未确认可用的本机 Agent。任务仍保留，请检查工作台中的 Agent 接入。');
  if(row.summary)add(reply,'p',row.summary);
  if(row.operationPending&&!receiptFault)operationAction(reply,row.id);
  if(row.unsent&&!receiptFault)restoreUnsent(reply,row);
  if(row.planPending)workspaceReview(reply,row.id,'在工作台确认计划 ↗');
  if(row.cursorGap)add(reply,'p','已跳过无法归属此次运行的片段。','sub');
  if(!receiptFault&&row.manualHandoff&&who){
    const session=who,own=row.id;
    action(reply,'发起 Agent 接班',()=>void openManualHandoff((path,body)=>request(session,tasks+'/'+own+path,body),
      ()=>same(session)&&selected===own,id=>void open(id,true)));
  }
  if(row.handoffNext)action(reply,'查看接班任务',()=>void open(row.handoffNext,true));
  if(row.gate)renderApproval(reply,row,decision=>{
    if(selected===row.id&&rows.get(row.id)===row)void decide(row,decision);
  },sameReview,oldOpen,oldScroll);
  if(row.loaded&&!row.gate&&!runningStates.has(row.state)&&pagedActivity){
    const bar=add(header,'div',undefined,'task-buttons');
    const overview=action(bar,'任务概览 ›',()=>inspectMessage(row,overview));
    overview.className='disclosure';
  }
  if(production&&!row.unsent&&row.loaded&&!row.gate&&(row.state!=='queued'||row.inlineReply)){
    if(row.inlineReply){
      displayOutput(reply,row);
      if(!receiptFault&&!row.origin)replyFeedback(reply,row);
    }else if(!row.revealed)action(reply,'查看 Agent 回复',()=>{row.revealed=true;paint();void refreshSelected();},receiptFault);
    else{
      displayOutput(reply,row,true);
      if(!receiptFault&&!row.origin)replyFeedback(reply,row);
      action(reply,'收起回复',()=>{clearReply(row);paint();});
    }
  }
  if(!receiptFault&&production&&row.rollbackReview&&who){
    const session=who,container=add(reply,'div',undefined,'rollback-review');
    mountRollbackReview(container,(step,body)=>request(session,tasks+'/'+row.id+'/rollback/'+step,body),
      ()=>same(session)&&selected===row.id);
  }
  exchange.setAttribute('aria-label','任务 '+row.id.slice(0,8));
  renderTalks(Infinity);
  if(restore)restore();
  if(pinned)anchorEnd();else syncLatest();
}
`;
