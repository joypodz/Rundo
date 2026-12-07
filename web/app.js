'use strict';
const form=document.getElementById('submit'), input=document.getElementById('task'), list=document.getElementById('tasks'), notice=document.getElementById('notice');
const labels={queued:'已排队',waiting_approval:'待批准',running:'执行中',succeeded:'已交付',cancelled:'已取消',failed:'失败',needs_review:'待核对'};
const deliveries=document.getElementById('deliveries'), scenario=document.getElementById('scenario');
const scenarioLabel={success:'正常交付',slow:'慢任务',failure:'执行失败',timeout:'执行超时',approval:'等待审批'};
const retryEvents=new Map();
let pending=null, newest=0, lastTasks='';
let selectedFollowup=null, followupRequest=null, followupRead=0, followupSubmitting=false;
const followupPanel=document.getElementById('followups'), followupForm=document.getElementById('followup-form');
const followupInput=document.getElementById('followup-input'), followupNotice=document.getElementById('followup-notice');
const followupList=document.getElementById('followup-messages'), followupLabels={pending:'已保存，待处理',processed:'模拟执行已处理',unconfirmed:'原任务已停止接收，未确认处理'};

async function request(path,body) {
  const res=await fetch(path,body===undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json','X-Rundo-Request':'1'},body:JSON.stringify(body)});
  const data=await res.json(); if(!res.ok)throw new Error(data.error || '服务未响应');return data;
}
function element(tag,value,style) {const n=document.createElement(tag);n.textContent=value;if(style)n.className=style;return n;}
async function refresh(){
  const sequence=++newest;const [{tasks},{messages}]=await Promise.all([request('/api/tasks'),request('/api/inbox')]);
  if(sequence!==newest)return;
  const snapshot=JSON.stringify(tasks);
  if(snapshot!==lastTasks){
  lastTasks=snapshot;
  const rows=tasks.map(t=>{
    const li=document.createElement('li');
    li.append(element('div',(labels[t.state]||t.state)+(t.cancelRequested&&t.state==='running'?' · 正在取消':'')+' · '+t.id.slice(0,8)+' · '+(scenarioLabel[t.scenario]||'模拟'),'status '+(t.state==='failed'?'state-failed':'')),element('p',t.prompt));
    if(t.result)li.append(element('p',t.result.verification,'note'));
    if(t.error)li.append(element('p',t.error,'note'));
    if(t.retryOf)li.append(element('p','重试自 '+t.retryOf.slice(0,8),'note'));
    const retried=tasks.find(c=>c.retryOf===t.id);
    if(retried)li.append(element('p','已创建重试任务 '+retried.id.slice(0,8),'note'));
    if(t.state==='waiting_approval'){
      li.append(element('p','请在 '+new Date(t.approvalDeadline).toLocaleString()+' 前决定；过期不会执行。','note'));
      for(const [decision,label] of [['approve','批准模拟执行'],['reject','拒绝执行']]){
        const b=element('button',label,'secondary');b.type='button';b.style.marginRight='8px';
        b.onclick=async()=>{b.disabled=true;try{
          await request('/api/tasks/'+t.id+'/approval',{decision});
          notice.textContent=decision==='approve'?'已批准，任务进入队列。':'已拒绝，任务不会执行。';
          await refresh();
        }catch(e){notice.textContent=e.message;b.disabled=false;}};
        li.append(b);
      }
    }
    if(t.state==='failed'&&!retried){
      const b=element('button','用正常模拟重试','secondary');b.type='button';
      b.onclick=async()=>{
        b.disabled=true;
        if(!retryEvents.has(t.id))retryEvents.set(t.id,crypto.randomUUID());
        try{
          const {task}=await request('/api/tasks/'+t.id+'/retry',{eventId:retryEvents.get(t.id)});
          notice.textContent='重试任务 '+task.id.slice(0,8)+' 已接单，原失败记录保留。';
          await refresh();
        }catch(e){notice.textContent=e.message;b.disabled=false;}
      };li.append(b);
    }
    if(['queued','running'].includes(t.state)&&!t.cancelRequested){
      const b=element('button','取消','secondary');b.type='button';b.onclick=async()=>{b.disabled=true;try{await request('/api/tasks/'+t.id+'/cancel',{});await refresh();}catch(e){notice.textContent=e.message;b.disabled=false;}};li.append(b);
    }
    const details=element('button','查看轨迹','secondary');details.type='button';
    details.onclick=async()=>{try{
      const {events}=await request('/api/tasks/'+t.id+'/timeline');
      const ol=document.getElementById('timeline-events');
      ol.replaceChildren(...events.map(e=>element('li',(labels[e.state]||e.state)+(e.kind==='checkpoint'?'（迁移时状态）':'')+' · '+new Date(e.occurredAt).toLocaleTimeString())));
      document.getElementById('timeline').hidden=false;
    }catch(e){notice.textContent=e.message;}};
    li.append(details);
    const follow=element('button','任务跟进','secondary');follow.type='button';
    follow.onclick=()=>openFollowups(t);
    li.append(follow);
    return li;
  });
  list.replaceChildren(...(rows.length?rows:[element('li','还没有任务','note')]));
  }
  if(selectedFollowup){
    const current=tasks.find(task=>task.id===selectedFollowup);
    followupForm.hidden=!current || current.cancelRequested || !['queued','running'].includes(current.state);
    await readFollowups(selectedFollowup);
  }
  if(sequence!==newest)return;
  const notices=messages.map(m=>element('li',m.text));
  if(deliveries.textContent !== notices.map(n=>n.textContent).join('')) deliveries.replaceChildren(...notices);
}
async function readFollowups(id){
  const sequence=++followupRead;
  const {followups}=await request('/api/tasks/'+id+'/followups');
  if(id!==selectedFollowup || sequence!==followupRead)return;
  followupList.replaceChildren(...(followups.length?followups.map(m=>{
    const li=element('li',m.text);
    li.append(element('p',followupLabels[m.status] || m.status,'note'));
    return li;
  }):[element('li','暂无跟进','note')]));
}
async function openFollowups(task){
  if(followupSubmitting)return;
  if(selectedFollowup!==task.id){
    followupRequest=null;followupInput.value='';followupNotice.textContent='';followupList.replaceChildren();
  }
  selectedFollowup=task.id;
  document.getElementById('followup-title').textContent='跟进任务 '+task.id.slice(0,8)+'：'+task.prompt;
  followupForm.hidden=task.cancelRequested || !['queued','running'].includes(task.state);
  followupPanel.hidden=false;
  if(!followupForm.hidden)followupInput.focus();else followupPanel.scrollIntoView();
  try{await readFollowups(task.id);}catch(e){followupNotice.textContent=e.message;}
}
document.getElementById('followup-close').onclick=()=>{
  if(followupSubmitting)return;
  selectedFollowup=null;followupPanel.hidden=true;
  followupRequest=null;followupInput.value='';
};
followupForm.onsubmit=async e=>{
  e.preventDefault();
  const id=selectedFollowup,text=followupInput.value.trim();
  if(!id || !text || followupSubmitting)return;
  followupSubmitting=true;
  const button=followupForm.querySelector('button');
  button.disabled=true;followupInput.readOnly=true;
  if(followupRequest?.text!==text)followupRequest={text,eventId:crypto.randomUUID()};
  try{
    await request('/api/tasks/'+id+'/followups',followupRequest);
    followupRequest=null;followupInput.value='';
    followupNotice.textContent='已保存给任务 '+id.slice(0,8)+'，可在这里查看是否处理。';
    await readFollowups(id);
  }catch(e){followupNotice.textContent=e.message;}
  finally{followupSubmitting=false;button.disabled=false;followupInput.readOnly=false;}
};
form.onsubmit=async e=>{
  e.preventDefault();
  const text=input.value.trim();if(!text)return;
  const b=form.querySelector('button');b.disabled=true;
  if(pending?.text!==text||pending.scenario!==scenario.value)pending={text,scenario:scenario.value,eventId:crypto.randomUUID()};
  try{const {task}=await request('/api/tasks',pending);pending=null;notice.textContent='已接单 '+task.id.slice(0,8)+'。不用等任务完成，可以继续提交。';input.value='';await refresh();}
  catch(e){notice.textContent=e.message;}
  finally{b.disabled=false;}
};
const poll=()=>refresh().catch(()=>{notice.textContent='暂时连不上后端，稍后自动重试。';});
poll();setInterval(poll,900);
