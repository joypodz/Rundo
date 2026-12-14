import {activityLabelsJs} from '../runtime/activity-labels.ts';

/** Inspect one run. An explicit copy can fill its editor but cannot submit or approve. */
export const chatProgressJs=String.raw`
${activityLabelsJs}
const progressPanel=$('progress'),progressItems=$('progress-items');
// A plain draft can be staged for this exact live task. Navigation, local
// questions, model chat, prepared drafts and a saved steer never opt in.
function supplementDraft(row,plan){
  if(!row?.inlineReply||viewingTask||!row.loaded||row.id!==selected||row.acting||row.pendingInput||
    row.inputText||row.inputMode==='steer'||!canSupplement({row}))return;
  const source=$('message').value;
  if((plan??nextSend(source.trim())).kind==='request'&&!manualDraft()&&!onceProfile&&
    (source.length<=1000||encoder.encode(source).byteLength<=3000))return source;
}
function syncSupplementAction(row,plan){
  const button=$('run').querySelector('.supplement');
  if(!button)return;
  button.hidden=Boolean(routeState());
  const copy=Boolean(supplementDraft(row,plan));
  if(button.dataset.copy===String(copy))return;
  button.dataset.copy=String(copy);
  button.textContent=copy?'作为补充':'补充说明';
  button.title=copy?'将草稿复制到当前任务，核对后另行批准':'给当前任务补充说明';
}
// Keep controls in reach below long live output. Preserve keyboard focus
// through unrelated refreshes and invalidate detached controls on navigation.
function syncRunBar(row){
  const bar=$('run'),session=who;
  const live=session&&row?.loaded&&!row.gate&&runningStates.has(row.state);
  const key=live?[row.id,row.state,row.phase,!!row.planPending,!!row.stopping,!!row.handoff,!!row.acting,pagedActivity,activityInputs].join('/'):undefined;
  if(syncRunBar.key===key&&syncRunBar.row===(live?row:undefined))return;
  syncRunBar.key=key;syncRunBar.row=live?row:undefined;
  bar.replaceChildren();bar.hidden=!live;
  if(!live)return;
  const control=(label,execute,style)=>{
    const button=action(bar,label,()=>{
      if(!same(session)||!bar.contains(button)||selected!==row.id||rows.get(row.id)!==row||row.acting)return;
      execute(button);
    },row.acting);
    button.className=style;
    button.setAttribute('aria-describedby','chat-heading');
  };
  const stopping=row.state==='cancel_requested'||row.stopping;
  const phase=add(bar,'span',stopping?'停止待确认':row.planPending?'待确认计划':row.phase==='unconfirmed'?'待核对':
    row.phase==='retrying'?'重试中':row.phase==='awaiting-output'?'已接收':labels[row.state],'phase');
  phase.classList.toggle('running',!stopping&&row.state==='running'&&row.phase!=='unconfirmed');
  if(pagedActivity){
    control('任务概览 ›',button=>inspectMessage(row,button),'disclosure');
    if(activityInputs&&!row.origin&&row.state==='running'&&!stopping&&!row.handoff&&row.phase!=='unconfirmed'){
      control('补充说明',button=>showProgress(row,'inputs',button.dataset.copy==='true'?supplementDraft(row):undefined),'supplement');
      syncSupplementAction(row);
    }
  }
  if(!stopping)control('请求取消',()=>void cancel(row),'stop');
}
let progressView;
const inputExtensions=$('input-extensions'),templates=$('input-templates');
const progressNote=text=>{$('progress-status').textContent=text;};
const activeProgress=v=>Boolean(v&&v===progressView&&same(v.session)&&!v.stop.signal.aborted&&
  activities.open&&!progressPanel.hidden&&(v.owner?currentInspector(v.owner):rows.get(v.row.id)===v.row));
const progressTask=v=>v.owner?.task||v.row;
function acceptingInput(v){
  const task=progressTask(v);
  return !receiptFault&&!v.owner?.origin&&task.state==='running'&&!task.stopping&&!task.cancellationRequested&&
    !task.handoff&&task.phase!=='unconfirmed';
}
function resetProgress(){
  const view=progressView;
  if(view){view.stop.abort();clearTimeout(view.timer);}
  progressView=undefined;progressItems.replaceChildren();progressNote('');
  inputExtensions.open=false;templates.replaceChildren();
  $('input-form').hidden=true;$('input-text').value='';$('input-mode').value='queue';
  $('progress-link').removeAttribute('href');$('progress-title').textContent='任务动态';
}
function renderLog(data){
  if(!Array.isArray(data.items)||!Array.isArray(data.toolSummary)||data.items.length>64||data.toolSummary.length>64)throw Error();
  // Use the same persisted clock for both ends. A restored or interrupted
  // run can be missing either event. Never substitute a browser timestamp.
  const at=name=>data.items.find(e=>e.kind+'.'+e.state===name)?.at;
  const timings=add(progressItems,'dl',undefined,'timings');
  for(const [label,from,to] of [
    ['批准后排队','approval.approved','task.submitting'],
    ['启动到接收','task.submitting','task.running'],
    ['等待首段','task.running','output.attached'],
  ]){
    const start=at(from),end=at(to);
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<start)continue;
    const ms=end-start;
    const pair=add(timings,'div');
    add(pair,'dt',label);
    add(pair,'dd',ms<1000?ms+' 毫秒':(ms/1000).toFixed(1)+' 秒');
  }
  if(!timings.childElementCount)timings.remove();
  const report=add(progressItems,'ol');
  for(const event of data.items){
    const name=event.kind+'.'+event.state;
    if(!Object.hasOwn(timelineLabels,name)||!Number.isSafeInteger(event.at))continue;
    const li=add(report,'li',timelineLabels[name]);
    add(li,'time',new Date(event.at).toLocaleString());
  }
  if(!report.childElementCount)add(report,'li','还没有可确认的记录。');
  const stats=data.toolSummary.filter(it=>Object.hasOwn(toolLabels,it.kind)&&['completed','failed'].includes(it.status)&&Number.isSafeInteger(it.count)&&it.count>0);
  if(stats.length){
    const totals=add(progressItems,'div',undefined,'summary');add(totals,'strong','工具活动');
    for(const item of stats)add(totals,'p',toolLabels[item.kind]+' · '+(item.status==='completed'?'完成':'失败')+' '+item.count+' 次');
  }
}
function canSupplement(v){
  return acceptingInput(v)&&
    !(v.limit&&(v.limit.confirmed>=v.limit.maximum||v.limit.uncertain));
}
function canCopyComposer(v){
  return activeProgress(v)&&v.tab==='inputs'&&v.ready&&!v.busy&&!v.row.pendingInput&&canSupplement(v)&&
    !sending&&!draft&&!pendingId&&!checking&&!modelMode&&Boolean($('message').value.trim());
}
function copyComposer(v){
  if(!canCopyComposer(v))return;
  const input=$('input-text'),source=$('message').value;
  if(input.value){progressNote('已保留补充说明。请先清空文字再填入。');input.focus();return;}
  if(encoder.encode(source).byteLength>3000){progressNote('主输入框的草稿超过 3,000 字节，请先缩短。没有截取内容。');return;}
  inputExtensions.open=false;
  input.value=v.row.inputText=source;
  input.focus();
  progressNote('原草稿已保留。请核对这条补充和送达方式，尚未提交。');
}
$('input-copy').addEventListener('click',()=>copyComposer(progressView));
function syncProgress(v){
  if(!activeProgress(v))return;
  const pending=v.row.pendingInput,unavailable=!canSupplement(v);
  if(v.tab==='inputs'&&v.ready&&unavailable&&v.row.inputText&&!pending)
    progressNote('原任务不再接受补充。已保留草稿，没有发送。');
  $('input-form').hidden=v.tab!=='inputs'||(!v.ready||unavailable)&&!v.row.inputText&&!pending;
  $('input-text').readOnly=$('input-mode').disabled=Boolean(v.busy||pending||unavailable);
  $('input-copy').hidden=!canCopyComposer(v);
  $('input-submit').disabled=v.busy||!pending&&(!v.ready||unavailable);
  $('input-edit').hidden=!pending||v.busy||!v.ready||v.missing!==pending;
  $('input-submit').textContent=pending?'核对上次补充':'提交核对';
  inputExtensions.hidden=!extOn||!v.ready||unavailable||v.busy||!!pending;
  if(inputExtensions.hidden)inputExtensions.open=false;
  for(const el of progressItems.querySelectorAll('button'))el.disabled=!!v.busy||!v.ready||!acceptingInput(v);
}
// Opt-in templates can only populate an empty supplement in the still-open
// view. Never pass the task, current mode, or either editor to the catalogue.
function inputTarget(v){
  return activeProgress(v)&&v.tab==='inputs'&&v.ready&&extOn&&!v.busy&&canSupplement(v)&&
    !v.row.pendingInput&&!inputExtensions.hidden&&inputExtensions.open;
}
async function fillInput(v,id,item,revision,button){
  const valid=()=>inputTarget(v)&&templates.contains(button);
  const input=$('input-text');
  if(!valid())return;
  if(input.value){progressNote('已保留补充说明。请先清空文字再填入。');input.focus();return;}
  button.disabled=true;
  try{
    const result=await resolveContribution(v.session,id,item,revision,'task.input',v.stop.signal);
    if(!valid())return;
    if(input.value){progressNote('已保留你刚输入的补充说明。');return;}
    input.value=v.row.inputText=result.text;
    inputExtensions.open=false;input.focus();
    progressNote('已填入补充说明。请核对文字和送达方式，尚未提交。');
  }catch(e){
    if(!valid())return;
    if(e?.status===401)recover(v.session,e,'连接已失效。');
    else{
      progressNote('扩展可能已变更，请重新展开核对。');
      inputExtensions.open=false;void readPins();
    }
  }finally{button.disabled=false;}
}
async function inputTemplates(v,after){
  if(!inputTarget(v))return;
  const ticket=v.templateTicket={},current=()=>inputTarget(v)&&v.templateTicket===ticket;
  if(!after)templates.replaceChildren();
  templates.querySelector('.more')?.remove();
  const note=add(templates,'p','正在读取模板…','sub');
  try{
    const value=await request(v.session,extPath+'?mode=inputs'+(after?'&after='+encodeURIComponent(after.id):''),
      undefined,4500,v.stop.signal);
    if(!current())return;
    const {items,revision}=value;
    if(!digest.test(revision)||!Array.isArray(items)||items.length>12||after&&after.revision!==revision)throw Error();
    if(!items.length&&!after){
      note.textContent='添加快捷操作时勾选「也用于补充说明」，就能在这里使用。';return;
    }
    note.remove();
    for(const item of items){
      const card=add(templates,'section',undefined,'extension');
      add(card,'strong',item.title);
      const buttons=add(card,'div',undefined,'card-actions');
      for(const opt of item.actions){
        if(opt.type!=='draft')throw Error();
        const button=action(buttons,'填入 · '+opt.label,()=>void fillInput(v,item.id,opt,revision,button));
      }
    }
    if(value.after)action(templates,'加载更多',()=>void inputTemplates(v,{id:value.after,revision})).className='more';
  }catch(e){
    if(!current())return;
    if(e?.status===401)recover(v.session,e,'连接已失效。');
    else{templates.replaceChildren();add(templates,'p','未能核对模板，请重新展开。','sub');}
  }
}
inputExtensions.addEventListener('toggle',()=>{
  if(inputExtensions.open)void inputTemplates(progressView);else templates.replaceChildren();
});
function confirmInput(row,body,item){
  if(!item||item.mode!==body.mode||item.text!==body.text||!uuid.test(item.id)||!digest.test(item.digest))throw Error();
  if(row.pendingInput!==body)return;
  row.pendingInput=undefined;row.inputText='';row.inputMode='queue';
  if(progressView?.row===row){
    $('input-text').value='';$('input-mode').value='queue';
    syncProgress(progressView);
  }
}
function renderInputs(v,data){
  if(!Array.isArray(data.items)||data.items.length>32)throw Error();
  const limit=data.turnLimit;v.limit=limit;
  if(limit&&Number.isSafeInteger(limit.confirmed)&&Number.isSafeInteger(limit.maximum))
    add(progressItems,'p','本次运行已确认追加 '+limit.confirmed+' / '+limit.maximum+' 轮。'+(limit.uncertain?'有一条尚未确认送达。':''),'sub');
  if(!data.items.length)add(progressItems,'p','这项任务还没有补充说明。','sub');
  for(const item of data.items){
    if(!uuid.test(item.id)||!digest.test(item.digest)||!Object.hasOwn(followStates,item.state)||!['queue','steer'].includes(item.mode)||typeof item.text!=='string')throw Error();
    const card=add(progressItems,'div',undefined,'extension');
    add(card,'strong',(item.mode==='steer'?'中止本轮并转向':'本轮结束后追加')+' · '+followStates[item.state]);
    add(card,'pre',item.text);
    if(item.state==='pending'&&Number.isSafeInteger(item.expiresAt)){
      add(card,'p','请在 '+new Date(item.expiresAt).toLocaleTimeString()+' 前确认。','sub');
      const actions=add(card,'div',undefined,'actions');
      for(const [key,label] of [['approve','批准这条补充'],['reject','拒绝']]){
        const button=action(actions,label,()=>{
          if(!button.isConnected||!acceptingInput(v))return;
          void changeProgress(v,'/'+item.id+'/approval',{digest:item.digest,decision:key});
        });
      }
    }
  }
  if(!canSupplement(v))add(progressItems,'p','当前不能继续追加。已输入的文字可以复制。','sub');
}
async function loadProgress(v,notice,quiet=false){
  if(!activeProgress(v)||v.busy)return;
  clearTimeout(v.timer);
  const ticket=++v.ticket,log=v.tab==='log',tab=v.tab,pending=!log&&v.row.pendingInput;
  const fresh=()=>activeProgress(v)&&ticket===v.ticket&&tab===v.tab;
  if(!quiet)progressNote('正在核对…');
  try{
    const path=log?'/timeline':'/followups'+(pending?'?requestId='+encodeURIComponent(pending.requestId):'');
    const data=await request(v.session,tasks+'/'+v.row.id+path,undefined,4500,v.stop.signal);
    if(!fresh())return;
    const version=JSON.stringify([tab,progressTask(v).state,progressTask(v).cancellationRequested,v.row.stopping,data]);
    if(v.version!==version){
      progressItems.replaceChildren();
      if(log)renderLog(data);else renderInputs(v,data);
      v.version=version;
    }
    if(pending&&v.row.pendingInput===pending){
      if(data.receipt===null){
        v.missing=pending;
        progressNote('暂时没有查到这条补充。已保留文字，未重新提交。');
      }else{
        confirmInput(v.row,pending,data.items.find(item=>item.id===data.receipt));
        progressNote('已核对这条补充的记录。请查看当前状态。');
      }
    }else if(!quiet||!v.ready)progressNote(notice||(log?'仅展示执行事件和工具分类。':'补充需单独批准。不会改写原任务。'));
    v.ready=true;syncProgress(v);
  }catch(e){
    if(fresh()){
      v.ready=false;syncProgress(v);
      progressNote('状态未确认，请刷新核对。');
      if(e?.status===401)recover(v.session,e,'连接已失效。');
    }
  }finally{
    if(fresh()&&!document.hidden&&runningStates.has(progressTask(v).state))v.timer=setTimeout(()=>void loadProgress(v,undefined,true),1800);
  }
}
async function changeProgress(v,path,body){
  if(!activeProgress(v)||v.tab!=='inputs'||v.busy)return;
  v.busy=true;v.ticket++;clearTimeout(v.timer);syncProgress(v);progressNote('正在保存…');
  const {row,session}=v;let message;
  try{
    // A lost response can be looked up using this same request ID. No retry loop.
    const saved=await request(session,tasks+'/'+row.id+'/followups'+path,body);
    if(!same(session)||rows.get(row.id)!==row)return;
    if(!saved?.item||!uuid.test(saved.item.id)||!digest.test(saved.item.digest))throw Error();
    if(!path)confirmInput(row,body,saved.item);
    message=path?'已记录这条补充的决定。':'已保存。请核对内容和送达方式。';
    lastHistory=0;
  }catch(e){
    if(!same(session))return;
    if(e?.status===401){recover(session,e,'连接已失效。');return;}
    message='结果未确认。请核对记录，未自动重发。';
  }finally{
    v.busy=false;
    if(activeProgress(v)){syncProgress(v);void loadProgress(v,message);}
  }
}
function showProgress(row,tab,source,owner){
  if(!who||!pagedActivity||progressView?.busy||!['log','inputs'].includes(tab))return;
  if(owner?!currentInspector(owner)||owner.id!==row.id:rows.get(row.id)!==row||selected!==row.id&&progressView?.row!==row)return;
  const inputs=activityInputs&&!owner?.origin&&!row.origin&&!row.handoff&&!owner?.task.handoff;
  if(tab==='inputs'&&!inputs)return;
  if(!owner&&inspector)resetInspector();
  resetProgress();showPane('progress');startPane();
  const v=progressView={session:who,row,owner,tab,ticket:0,busy:false,stop:new AbortController()};
  $('progress-back').hidden=!owner;
  $('progress-items').parentElement.scrollTop=0;
  $('input-text').labels[0].textContent='补充给任务 '+row.id.slice(0,8);
  $('progress-title').textContent='任务 '+row.id.slice(0,8);
  $('progress-link').href=surface.workspacePath+'#rundo-task='+row.id;
  for(const el of progressPanel.querySelectorAll('[data-pane]')){
    el.setAttribute('aria-pressed',String(el.dataset.pane===tab));el.hidden=el.dataset.pane==='inputs'&&!inputs;
  }
  progressPanel.querySelector('[data-pane][aria-pressed=true]').focus({preventScroll:true});
  $('input-text').value=row.inputText||'';$('input-mode').value=row.inputMode||'queue';
  void loadProgress(v).then(()=>{
    // Recheck the receipt, both drafts and the mode after the async read.
    if(source&&activeProgress(v)&&$('input-mode').value==='queue'&&source===supplementDraft(row))copyComposer(v);
  });
}
$('input-text').addEventListener('input',()=>{if(activeProgress(progressView))progressView.row.inputText=$('input-text').value;});
$('input-mode').addEventListener('change',()=>{if(activeProgress(progressView))progressView.row.inputMode=$('input-mode').value;});
$('input-form').addEventListener('submit',event=>{
  event.preventDefault();
  const v=progressView;
  if(!activeProgress(v)||v.tab!=='inputs'||v.busy)return;
  if(v.row.pendingInput){void loadProgress(v);return;}
  if(!v.ready||!canSupplement(v))return;
  const text=$('input-text').value.trim();
  if(!text||new TextEncoder().encode(text).byteLength>3000){progressNote('请填写 3,000 字节以内的补充。');return;}
  v.row.pendingInput={requestId:crypto.randomUUID(),mode:$('input-mode').value,text};
  void changeProgress(v,'',v.row.pendingInput);
});
$('input-edit').addEventListener('click',()=>{
  const v=progressView;
  if(!activeProgress(v)||v.busy||!v.ready||!v.missing||v.missing!==v.row.pendingInput)return;
  if(!confirm('结束核对会保留文字。上一条补充仍可能到达，请先查看记录，避免重复批准。'))return;
  v.row.pendingInput=v.missing=undefined;syncProgress(v);$('input-text').focus();
  progressNote('已恢复编辑。重新提交前请查看已有记录。');
});
$('progress-refresh').addEventListener('click',()=>void loadProgress(progressView));
for(const button of progressPanel.querySelectorAll('[data-pane]'))button.addEventListener('click',()=>{
  if(progressView)showProgress(progressView.row,button.dataset.pane,undefined,progressView.owner);
});
$('progress-back').addEventListener('click',()=>backActivity());
document.addEventListener('visibilitychange',()=>{
  if(!activeProgress(progressView))return;
  if(document.hidden)clearTimeout(progressView.timer);else void loadProgress(progressView);
});
`;
