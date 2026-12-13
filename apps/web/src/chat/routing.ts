import {workPlanJs} from './browser-sources.ts';
import {chatInputsJs} from './routed-inputs.ts';

/** The owner can always change a suggestion. Freeze its launch and mode
 * for this edit. A late completion must not turn Enter into a new launch. */
export const chatRoutingJs=String.raw`
const planWork=(${workPlanJs});
let routingEnabled=false,routeDraft;
const routePicker=$('route-task');
function forgetRoute(){
  routeDraft=undefined;$('route').hidden=true;
  routePicker.replaceChildren();$('route-note').textContent='';
}
function workLabel(row){
  return Array.from(row.text.split(/[\r\n\u2028\u2029]/u,1)[0]).slice(0,26).join('').replace(/\p{C}/gu,' ').trim()||'任务';
}
function workMode(row){
  if(!row?.inlineReply||!row.chatSource||!row.text||!row.startApproved||!row.approvalId||
    row.agentReview===null||row.acpReview===null||
    row.stopping||row.gate||row.planPending||row.handoff||row.phase==='unconfirmed'||row.unsent||row.summary)return;
  if(row.state==='succeeded'&&row.readComplete&&row.output&&!row.incomplete&&!row.cursorGap)return 'quote';
  if(['queued','submitting','running'].includes(row.state))return 'follow';
}
function workCandidates(){
  return threadIds.flatMap(id=>{
    const row=rows.get(id),mode=workMode(row);
    return mode?[{id,mode,approvalId:row.approvalId,text:row.text,label:workLabel(row)}]:[];
  });
}
function chooseWork(text,choice,items,manual){
  routeDraft={text,choice,items,manual};
  routePicker.replaceChildren();
  if(!choice)routePicker.add(new Option('选择要继续的任务',''));
  for(const item of items){
    const sameLabel=items.filter(x=>x.label===item.label).length>1;
    routePicker.add(new Option((item.mode==='quote'?'引用 · ':'追加 · ')+item.label+
      (sameLabel?' · '+item.id.slice(0,8):''),item.id));
  }
  routePicker.add(new Option('另起新任务','new'));
  routePicker.value=choice;
}
function pinWork(row){
  const text=$('message').value.trim();
  if(!who||!routingEnabled||viewingTask||manualDraft()||modelMode||draft||sending||pendingId||checking||
    receiptFault||text&&!['request','model'].includes(nextSend(text).kind)||workMode(row)!=='follow'||!threadIds.includes(row.id)){
    showStatus('请先核对当前草稿和原任务。没有发出消息。',{kind:'route'});return;
  }
  resetSendMode();onceProfile=undefined;chooseWork(text,row.id,workCandidates(),true);
  showStatus('');ui();$('message').focus();
}
function routeState(){
  const draft=routeDraft;
  if(!draft||$('route').hidden)return;
  const target=draft.items.find(x=>x.id===draft.choice);
  if(!target)return draft.choice==='new'?undefined:{kind:'choose'};
  const row=rows.get(target.id);
  if(!routingEnabled||!threadIds.includes(target.id)||!row||row.approvalId!==target.approvalId||
    workMode(row)!==target.mode||row.acting)return {kind:'stale',target};
  return {kind:target.mode,row,target};
}
function syncRoute(text,plan){
  const pinnedEmpty=!text&&routeDraft?.manual&&!routeDraft.text&&routeDraft.choice!=='new';
  if(!text&&!pinnedEmpty||!who||draft){if(routeDraft)forgetRoute();return;}
  if(viewingTask||manualDraft()||onceProfile||modelMode||plan.kind!=='request'&&!pinnedEmpty){
    $('route').hidden=true;return;
  }
  if(!routeDraft||routeDraft.text!==text){
    const items=routingEnabled?workCandidates():[];
    const result=planWork(text,items);
    if(result.kind==='new'&&!routeDraft)return;
    if(result.kind==='new'&&!routeDraft.manual){
      // Keep a lost destination visible while a user finishes typing.
      const was=routeDraft.items.find(x=>x.id===routeDraft.choice);
      if(!was||items.some(x=>x.id===was.id&&x.mode===was.mode)){forgetRoute();return;}
    }
    if(!routeDraft?.manual&&result.kind!=='new'){
      const choice=result.kind==='continue'?result.id:'';
      chooseWork(text,choice,items,false);
    }
    if(routeDraft)routeDraft.text=text;
  }
  if(!routeDraft)return;
  $('route').hidden=false;
  const state=routeState();
  const note=!state?'将创建独立任务':state.kind==='follow'?'本轮结束后追加，需单独批准':
    state.kind==='quote'?'原任务已结束，先预览引用':state.kind==='stale'?'目标已变化，按发送重新选择':'请选择任务或另起新任务';
  if($('route-note').textContent!==note)$('route-note').textContent=note;
  if(state)resetSendMode();
  return state;
}
routePicker.addEventListener('change',()=>{
  if(!routeDraft||sending||draft||!who)return;
  routeDraft.choice=routePicker.value;routeDraft.manual=true;
  if(statusTask?.kind==='route')showStatus('');
  resetSendMode();ui();$('message').focus();
});
function useWorkRoute(session,text){
  const route=routeState();
  if(!route)return false;
  if(routeDraft.text!==text||routePicker.value!==routeDraft.choice||manualDraft()||onceProfile||viewingTask||
    route.kind==='choose'||route.kind==='stale'){
    if(route.kind==='stale'){chooseWork(text,'',routingEnabled?workCandidates():[],true);ui();}
    showStatus(route.kind==='stale'?'原任务状态已变化，请重新选择。没有发出消息。':'请选择要继续的任务，或另起新任务。',{kind:'route'});
    routePicker.focus();return true;
  }
  if(route.kind==='follow'){
    if(encoder.encode(text).byteLength>3000)showStatus('补充内容最多 3000 字节，请缩短或另起新任务。');
    else void submitChatInput(session,route.row,text,route.target.approvalId);
    return true;
  }
  const row=route.row;
  if(!visibleWholeReply(row)){showStatus('当前无法核对完整回复，已保留草稿。');return true;}
  const input=$('message'),source=text+'\n\n'+replyQuote(row.output);
  if(encoder.encode(source).length>(currentBudget?.remaining??12000)){
    showStatus('完整引用放不下。请选取需要的文字或另起新任务，原文没有截短。');return true;
  }
  forgetRoute();markPreparedDraft();input.value=source;ui();input.focus();
  input.setSelectionRange(text.length,text.length);input.scrollTop=0;
  showStatus('已把原回复放进草稿。请核对后再发送，将单独审批新任务。',{kind:'quote'});
  return true;
}
${chatInputsJs}
`;
