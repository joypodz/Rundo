/** One send event per message. Lookup, model chat and an idempotent task
 * receipt have separate transports. A trusted send may request exact review. */
export const submissionJs=String.raw`
$('message').addEventListener('keydown',event=>{
  if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){
    event.preventDefault();
    // An unconfirmed submission can only be retried via the explicit retry button.
    if(!event.repeat&&!draft&&!$('send').disabled)submitGesture(event);
  }
});
function rememberTalk(talk){
  talks.push(talk);
  // Keep the one pending answer in its original slot while the owner asks
  // local questions, even when the bounded history rolls over.
  if(talks.length>12)talks.splice(talks[0].pending?1:0,1);
}
async function askModel(session,text){
  const size=s=>encoder.encode(s).byteLength;
  if(size(text)>4096){showStatus('模型问题最长 4096 字节，请缩短后重试。');return;}
  if(modelTurn)return;
  const registered=chatModel,turn=new AbortController(),input=$('message');
  const history=modelHistory.slice(-2);
  while(history.length&&history.reduce((s,p)=>s+size(p.question)+size(p.answer),size(text))>16384)history.shift();
  // The model owns one reply slot, never the composer or a later draft.
  returnToMain();
  const talk={index:++talkIndex,question:text,answer:'正在回答…',model:registered,pending:true};
  modelTurn=turn;turn.talk=talk;
  rememberTalk(talk);
  input.value='';topic=undefined;showStatus('');ui();paint();input.focus();
  try{
    const value=await request(session,'/v1/runtime/model-chat',{model:registered,history,question:text},33000,turn.signal);
    if(!same(session)||modelTurn!==turn)return;
    if(value?.model!==registered||typeof value.answer!=='string'||!value.answer.trim()||size(value.answer)>8192)throw Error('model');
    modelHistory=[...history,{question:text,answer:value.answer}].slice(-2);
    talk.answer=value.answer;
  }catch(e){
    if(!same(session)||modelTurn!==turn)return;
    if(e?.status===401){recover(session,e,'连接已失效。');return;}
    talk.answer='未收到可确认的回答，未自动重发或委派。';
    talk.reusable=text;
    if(!viewingTask&&canFill()&&(modelMode||mainChat()===registered)&&!attachments.length)input.value=text;
  }finally{
    if(same(session)&&modelTurn===turn){
      modelTurn=undefined;talk.pending=false;paint();ui();
    }
  }
}
// The subscription can be one event behind during a burst. An explicit
// inbox question gets a fresh owner count, without sending the question or
// holding the composer. Its response belongs only to this original bubble.
async function answerInbox(session,talk,source){
  let summary;
  try{
    const data=await request(session,tasks+'/origins',undefined,2500);
    checkChannelSummary(data);summary=data;
  }catch(e){
    if(e?.status===401){recover(session,e,'连接已失效。');return;}
  }
  if(!same(session)||!talks.includes(talk))return;
  const reply=channelAnswer(channelEnabled&&!receiptFault?summary:undefined,source,true);
  talk.answer=reply.answer;talk.activity=reply.activity;talk.checkingInbox=false;
  if(!viewingTask)paint();
}
function answerLocal(lookup,text){
  returnToMain();
  // Local questions never submit work. Web counts refer only to the visible window.
  const scoped=new Map(lastItems.map(item=>[item.id,item]));
  for(const id of threadIds)if(!scoped.has(id)&&rows.has(id))scoped.set(id,rows.get(id));
  const counts={pending:0,running:0,succeeded:0,other:0,total:scoped.size};
  for(const item of scoped.values()){
    const known=rows.get(item.id),state=known?.state??item.state;
    if(state==='queued'&&(known?.gate||(!known?.loaded&&(item.approval==='pending'||item.attention==='task'))))counts.pending++;
    else if(state!=='queued'&&runningStates.has(state))counts.running++;
    else if(state==='succeeded')counts.succeeded++;
    else counts.other++;
  }
  const result=localReply(lookup,counts);
  if(lookup==='status'||lookup==='pending'){
    const proposals=threadIds.flatMap(id=>rows.get(id)?.chatInputs??[]);
    const reviews=proposals.filter(input=>!input.issue&&input.item?.state==='pending').length;
    const waiting=proposals.filter(input=>!input.issue&&(!input.item||input.item.state==='awaiting_run')).length;
    if(reviews)result.answer+=' 当前话题另有 '+reviews+' 条补充待核对。';
    if(waiting)result.answer+=' '+waiting+' 条补充在等待接收回执。';
  }
  const source=Object.hasOwn(channelNames,lookup)?lookup:undefined,im=!!source||lookup==='channels';
  const checkingInbox=im&&channelEnabled;
  let activity;
  if(checkingInbox)result.answer='正在核对渠道待办…';
  else if(im||lookup==='status'&&channelEnabled){
    const item=channelAnswer(channelOffline?undefined:channelSummary,source,im);
    result.answer=im?item.answer:result.answer+' '+item.answer;
    activity=item.activity;
  }
  if(!activity&&!im&&['status','running','pending','succeeded'].includes(lookup)&&counts.total){
    activity={lane:lookup==='pending'||lookup==='status'&&counts.pending?'attention':
      lookup==='running'||lookup==='status'&&counts.running?'running':'history',im:false};
  }
  const reusable=!result.topic&&/^\/help\s+/i.test(text)?text.replace(/^\/help\s+/i,''):'';
  const talk={index:++talkIndex,question:text,answer:result.answer,reusable,activity,checkingInbox};
  topic=result.topic;rememberTalk(talk);
  if(checkingInbox)void answerInbox(who,talk,source);
  $('message').value='';paint();showStatus('只回答问题，未提交任务。',{kind:'local'});$('message').focus();
}
$('form').addEventListener('submit',async event=>{
  event.preventDefault();
  const session=who,text=$('message').value.trim();
  if(!session||event.submitter!==$('send'))return;
  const plan=nextSend(text);
  if(plan.kind==='blocked')return;
  if(encoder.encode(text).byteLength>12000){showStatus('内容太长，请缩短后重试。');return;}
  if(plan.kind==='model')return askModel(session,text);
  if(plan.kind==='local')return answerLocal(plan.lookup,text);
  if(plan.kind!=='request'&&plan.kind!=='retry')return;
  const gesture=plan.kind==='request'?sendGesture:undefined;
  const untrimmed=$('message').value;
  // This flag never goes on the wire. Do not use a quote, extension
  // template or unknown recovered request as a future routing subject.
  const chatSource=plan.kind==='request'&&!manualDraft()&&!viewingTask;
  // Reuse the exact request if acknowledgement is lost. Never launch a second task on retry.
  if(plan.kind==='request'){
    if(useWorkRoute(session,text))return;
    const profile=workerProfile(),workerMode=requestedMode(),materials=attachmentText();
    if(!validProfile(profile)){showStatus('指定 Agent 登记已变更。请重新选择，未发送。');return;}
    if(materials&&encoder.encode(text+materials).length>(currentBudget?.remaining??12000)){
      showStatus('正文与参考资料超过首轮额度。请缩短文字或移除资料。');return;
    }
    const signature=profileSignature(profile),ticket=focusTicket;
    sending=true;closeCapsules();ui();
    if(profile.model||registration(profile)?.codex)showStatus('正在核对模型和审批方式…');
    try{
      const wire=await workerRequest(session,profile,workerMode);
      if(!same(session))return;
      if(receiptFault||focusTicket!==ticket||!validProfile(profile)||signature!==profileSignature(workerProfile())||
        workerMode!==requestedMode()||$('message').value!==untrimmed||materials!==attachmentText()||routeState())throw Error('edited');
      draft={messageId:crypto.randomUUID(),text,...wire,materials,workerMode,referenceNames:attachments.map(a=>a.name),
        workerRevision:registration(profile)?.revision,workerDisplay:profileLabel(profile)};
    }catch(e){
      if(same(session)){
        sending=false;resetSendMode();inventories.delete(profileOwner(profile));ui();
        recover(session,e,'未能核对原来的 Agent、模型或审批方式。草稿已保留，请重新选择。没有发送任务。');
        $('message').focus();
      }
      return;
    }
  }
  const submitted=draft;
  const {materials,workerMode,workerDisplay,workerRevision,referenceNames,...wire}=submitted;
  topic=undefined;
  // Only the request identity survives reload; the prompt stays in memory.
  if(production)pendingId=submitted.messageId;
  if(session.dev)tabPending(pendingId);
  sending=true;$('message').value='';outgoing(text,'正在发送…');ui();showStatus('');
  try{
    const value=await request(session,tasks,{...surface.source,...wire,text:wire.text+materials,
      ...(gesture?{reviewScope:gesture.target.id,reviewRevision:gesture.revision}:{})});
    if(!same(session))return;
    const task=record(value),row=remember(task.id);
    row.expectedAgent=submitted.agentChoice;row.expectedAcp=submitted.acpChoice||submitted.acpPreset;row.inlineReply=true;row.chatSource=chatSource;
    row.workerMode=workerMode;row.workerDisplay=workerDisplay;row.workerRevision=workerRevision;row.referenceNames=referenceNames;
    row.text=submitted.text;row.afterTalk=talkIndex;row.state=task.state;row.availability=value.executionAvailability;
    let outcome='manual';
    if(matchesReceipt(gesture,submitted,value,task)){
      const {id:approvalId,actionDigest}=task.approval;
      $('outgoing-phase').textContent='已收到，正在确认启动…';
      try{
        const approved=await request(session,tasks+'/'+task.id+'/approval',{approvalId,actionDigest,decision:'approve'});
        if(!same(session))return;
        outcome=acknowledgeApproval(row,approved,{approvalId,actionDigest})?'approved':'unknown';
      }catch{if(!same(session))return;outcome='unknown';}
    }
    if(outcome!=='approved'&&directTarget)resetSendMode();
    if(pendingId===submitted.messageId)clearPending();
    outgoing('','');draft=undefined;finishComposer();$('message').value='';
    showStatus(outcome==='approved'?'已收到，正在启动。':outcome==='unknown'?'已接单，正在核对批准结果，请勿重发。':
      gesture?'发送条件已变化，请核对完整内容后批准。':'已接单。请核对内容，批准后才会启动。',
      {id:row.id,kind:outcome==='approved'?'approve':'ack'});
    // Give a send-and-approve turn the same brief foreground refresh as a
    // manual approval. An existing idle timer can otherwise miss a short run.
    void open(task.id,true).then(()=>{if(outcome==='approved')followTransition(session,row);});
  }catch(e){
    if(same(session)){$('message').value=untrimmed;outgoing('','');resetSendMode();paint();}
    if(same(session)&&e?.budget){
      currentBudget=e.budget;clearPending();draft=undefined;
      showStatus('首轮规则占用 '+currentBudget.reserved+' 字节，任务可用 '+currentBudget.remaining+' 字节。未接单，请缩短内容或调整规则。');
    }else if(same(session)&&e?.agentUnconfirmed){
      acp.invalidate();showStatus('指定 Agent 登记已变更。请核对上次委派后重新选择，未自动改派。');
    }else if(same(session)&&e?.choiceUnconfirmed){
      acp.invalidate();showStatus('模型选项未获确认。请先核对上次委派；如决定停止核对，请重新选择模型后再委派。未自动重发。');
    }else recover(session,e,'未收到接单确认。请点「重试委派」核对同一条消息，不会另起任务。');
  }
  finally{if(same(session)){sending=false;ui();$('message').focus();}}
});
`;
