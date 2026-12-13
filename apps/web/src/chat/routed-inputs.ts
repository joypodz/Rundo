/** A continuation has its own message identity, followed by a distinct,
 * exact approval. Keep the composer free while its receipt is in flight. */
export const chatInputsJs=String.raw`
const pendingStates=new Set(['awaiting_run','pending','approved','claimed']);
function ownsInput(session,row,entry){
  return same(session)&&rows.get(row.id)===row&&row.inlineReply&&threadIds.includes(row.id)&&row.chatInputs?.includes(entry);
}
function readInput(entry,item){
  if(!item||!uuid.test(item.id)||entry.item&&entry.item.id!==item.id||item.mode!=='queue'||item.text!==entry.text||
    !digest.test(item.digest)||!Object.hasOwn(followStates,item.state)||!Number.isSafeInteger(item.expiresAt))throw Error('receipt');
  // Keep button closures valid across unchanged polls. A changed grant,
  // deadline or state must replace the button before it can be used.
  const old=entry.item;
  if(!old||old.digest!==item.digest||old.state!==item.state||old.expiresAt!==item.expiresAt)entry.item=item;
  entry.issue='';
}
async function checkInput(session,row,entry){
  const data=await request(session,tasks+'/'+row.id+'/followups?turns=1&requestId='+entry.requestId);
  if(!ownsInput(session,row,entry))return;
  if(data.receipt===null&&!entry.item){entry.issue='missing';return;}
  readInput(entry,data.items.find(item=>item.id===data.receipt));
  if(Array.isArray(data.turns))row.turns=data.turns;
}
async function saveChatInput(session,row,entry,lookup=false,queued=false){
  // Navigating to another topic only changes the reader. Do not discard
  // the owner's already submitted work behind a slow earlier receipt.
  if(!same(session)||entry.busy||!queued&&!ownsInput(session,row,entry))return;
  if(receiptFault){entry.issue='refused';if(ownsInput(session,row,entry))paint();return;}
  entry.busy=true;
  if(ownsInput(session,row,entry))paint();
  try{
    if(lookup){await checkInput(session,row,entry);return;}
    const {text,requestId,approvalId}=entry;
    const result=await request(session,tasks+'/'+row.id+'/chat-input',{text,requestId,approvalId});
    if(!ownsInput(session,row,entry))return;
    if(result?.taskId!==row.id)throw Error('target');
    readInput(entry,result.item);
  }catch(error){
    if(!ownsInput(session,row,entry))return;
    if(error?.status===401){recover(session,error,'连接已失效。');return;}
    entry.issue='unknown';
    if(!lookup){
      // The write may have committed. Resolve the same ID once, never
      // repeat a POST or send this text to a different task automatically.
      try{
        await checkInput(session,row,entry);
        if(entry.issue==='missing'&&[400,403,404,409].includes(error?.status))entry.issue='refused';
      }catch(e){if(e?.status===401)recover(session,e,'连接已失效。');}
    }
  }finally{
    entry.busy=false;
    if(ownsInput(session,row,entry)){paint();if(!viewingTask)syncChatInputs(session);}
  }
}
function submitChatInput(session,row,text,approvalId,keepDraft=false){
  const inputs=row.chatInputs??=[];
  if(inputs.length>=32||inputs.filter(x=>!x.item&&!x.issue).length>=8){
    showStatus('这条任务的补充较多，请先核对已有回执。输入已保留。');return;
  }
  const entry={index:++talkIndex,requestId:crypto.randomUUID(),approvalId,text};
  inputs.push(entry);
  if(!keepDraft){
    resetSendMode();forgetRoute();lastEdit=topic=undefined;
    $('message').value='';showStatus('');ui();$('message').focus();
  }
  paint();
  // Order same-task writes while allowing another task to be sent at once.
  const prior=row.recording;
  row.recording=Promise.resolve(prior).then(()=>saveChatInput(session,row,entry,false,true));
}
async function decideInput(session,row,entry,item,decision){
  if(!ownsInput(session,row,entry)||entry.item!==item||entry.busy||receiptFault||viewingTask||
     row.approvalId!==entry.approvalId||workMode(row)!=='follow'||item.state!=='pending')return;
  entry.busy=true;paint();
  try{
    const value=await request(session,tasks+'/'+row.id+'/followups/'+item.id+'/approval',{digest:item.digest,decision});
    if(!ownsInput(session,row,entry))return;
    if(value?.item?.digest!==item.digest||value.item.state!==(decision==='approve'?'approved':'rejected'))throw Error('decision');
    readInput(entry,value.item);
  }catch(e){
    if(ownsInput(session,row,entry)){
      entry.issue='unknown';
      if(e?.status===401)recover(session,e,'连接已失效。');
    }
  }finally{
    entry.busy=false;
    if(ownsInput(session,row,entry)){
      row.nextInputRead=0;paint();syncChatInputs(session);
    }
  }
}
function syncChatInputs(session){
  if(!inMain(session)||!routingEnabled)return;
  for(const id of threadIds){
    const row=rows.get(id);
    if(!row?.chatInputs?.length||row.inputRead||row.nextInputRead>performance.now())continue;
    const checks=row.chatInputs.filter(x=>!x.busy&&x.item&&(x.issue||pendingStates.has(x.item.state)))
      .map(entry=>({entry,item:entry.item}));
    const final=row.readComplete&&!row.inputsFinal;
    if(!checks.length&&!final)continue;
    row.nextInputRead=performance.now()+630;
    const inputs=row.chatInputs;
    const job=request(session,tasks+'/'+id+'/followups?turns=1').then(data=>{
      if(!inMain(session)||row.chatInputs!==inputs||!ownsInput(session,row,inputs[0]))return;
      for(const {entry,item} of checks){
        if(entry.item!==item||entry.busy)continue;
        readInput(entry,data.items.find(x=>x.id===item.id));
      }
      if(Array.isArray(data.turns)&&data.turns.length<=32)row.turns=data.turns;
      if(final)row.inputsFinal=true;
      paint();
    }).catch(e=>{
      if(!same(session))return;
      if(e?.status===401){recover(session,e,'连接已失效。');return;}
      for(const {entry,item} of checks)if(entry.item===item&&!entry.busy)entry.issue='unknown';
      if(row.chatInputs===inputs)paint();
    }).finally(()=>{if(row.inputRead===job)row.inputRead=undefined;});
    row.inputRead=job;
  }
}
function visibleWholeReply(row){
  const nodes=row.parts?row.parts.map(part=>part.node):[row.liveText];
  return nodes.every(node=>node?.isConnected&&!node.hidden)&&nodes.map(node=>node.textContent).join('')===row.output;
}
// Only split at exact committed cursors. A missing boundary, an
// unrendered manual input or a gap keeps the full task reply.
function replyParts(row){
  const turns=row.inputsFinal?row.turns:row.wireTurns;
  if(!['running','succeeded'].includes(row.state)||row.cursorGap||row.incomplete||
    !turns?.length||!row.boundaries||!row.chatInputs)return;
  const parts=[{start:0,id:''}];
  for(const turn of turns){
    const start=row.boundaries[turn.after];
    if(!Number.isSafeInteger(turn.after)||!Number.isSafeInteger(start)||start<=parts.at(-1).start||
      start>=row.output.length||parts.some(p=>p.id===turn.id)||!row.chatInputs.some(e=>e.item?.id===turn.id))return;
    parts.push({start,id:turn.id});
  }
  const text=visibleReply(row);
  return parts.map((p,i)=>({...p,text:text.slice(p.start,parts[i+1]?.start)}));
}
function inputTimeline(){
  const result=[...talks];
  for(const id of threadIds){
    const row=rows.get(id);
    for(const entry of row?.chatInputs??[])result.push({index:entry.index,task:id,state:entry.item?.state,
      grant:entry.item?.digest,deadline:entry.item?.expiresAt,busy:entry.busy,issue:entry.issue,split:!!row.inputsFinal,
      turns:entry===row.chatInputs[0]?(row.inputsFinal?row.turns:row.wireTurns):undefined});
  }
  return result.sort((a,b)=>a.index-b.index);
}
function renderChatInput(card,talk){
  const session=who,row=rows.get(talk.task),entry=row.chatInputs.find(input=>input.index===talk.index);
  const item=entry.item;
  card.classList.add('chat-input');
  const user=add(card,'div',undefined,'bubble you');add(user,'strong','你');add(user,'p',entry.text);
  const reply=add(card,'div',undefined,'bubble agent');
  const label=workLabel(row);
  const ambiguous=threadIds.some(id=>id!==row.id&&rows.get(id)?.text&&workLabel(rows.get(id))===label);
  const link=action(reply,'↳ '+label+(ambiguous?' · '+row.id.slice(0,8):''),()=>{
    if(!card.isConnected||!ownsInput(session,row,entry))return;
    const original=row.liveText?.closest('article')??$('thread').querySelector('[data-work="'+row.id+'"]');
    original?.scrollIntoView({block:'nearest'});
  });
  link.className='input-link';link.title='回到原任务 · '+row.id.slice(0,8);
  const part=item&&row.parts?.find(p=>p.id===item.id);
  if(part){
    part.node=add(reply,'pre',part.text);
    if(row.preview&&row.parts.at(-1)===part)part.node.setAttribute('aria-busy','true');
    return;
  }
  const until=item?new Date(item.expiresAt).toTimeString().slice(0,8):'';
  const note=entry.busy?(item?'正在核对…':'正在记录补充…'):
    entry.issue==='refused'?'原任务无法接收，未另起任务。':entry.issue==='missing'?'尚未查到回执，未自动重发。':
    entry.issue?'回执待核对，请勿重复发送。':!item?'正在记录补充…':
    row.phase==='unconfirmed'&&pendingStates.has(item.state)?'原会话待核对，请勿重复发送。':
    item.state==='pending'?'已收到，批准后在本轮结束时追加。有效至 '+until+'。':
    item.state==='approved'?'已批准，需在 '+until+' 前送入原会话。':
    item.state==='claimed'?'已批准，等待原会话确认。':
    item.state==='expired'?'已过期，未发送给 Agent。':
    item.state==='inserted'?(row.readComplete?'已加入，回复见原任务。':'已加入原会话，正在等回复。'):followStates[item.state];
  add(reply,'p',note,'sub').setAttribute('role','status');
  if(entry.busy||receiptFault)return;
  const bar=add(reply,'div',undefined,'actions');
  const current=()=>card.isConnected&&ownsInput(session,row,entry)&&!entry.busy;
  if(entry.issue&&entry.issue!=='refused'){
    action(bar,'核对这条补充',()=>{if(current())void saveChatInput(session,row,entry,true);});
    if(entry.issue==='missing'&&workMode(row)==='follow')
      action(bar,'按原编号重试',()=>{if(current())void saveChatInput(session,row,entry);});
  }else if(item?.state==='pending'&&workMode(row)==='follow'){
    for(const [decision,label] of [['approve','批准这条补充'],['reject','拒绝补充']]){
      action(bar,label,event=>{
        if(!event.isTrusted||!current()||user.querySelector('p').textContent!==item.text)return;
        void decideInput(session,row,entry,item,decision);
      });
    }
  }else if(entry.issue==='refused'||['not_sent','expired','limit_reached'].includes(item?.state)){
    if(item?.state==='expired'&&workMode(row)==='follow'&&!entry.renewed){
      action(bar,'重新提交核对',event=>{
        if(!event.isTrusted||!current()||entry.renewed||entry.item!==item||viewingTask||
          workMode(row)!=='follow'||row.approvalId!==entry.approvalId||receiptFault)return;
        if(row.chatInputs.length>=32||row.chatInputs.filter(x=>!x.item&&!x.issue).length>=8)return;
        entry.renewed=true;submitChatInput(session,row,entry.text,entry.approvalId,true);
      });
    }
    action(bar,'带回输入框',()=>{
      if(!current())return;
      if(!canFill()){showStatus('输入框已有草稿，已保留。');return;}
      markPreparedDraft();$('message').value=entry.text;ui();$('message').focus();
      showStatus('已带回原文，请核对后再发送。',{kind:'quote'});
    });
  }
  if(!bar.childElementCount)bar.remove();
}
`;
