export const runtimeHtml=`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rundo 本机任务</title><link rel="stylesheet" href="/runtime/runtime.css"><script type="module" src="/runtime/runtime.js"></script>
</head><body><main><header><p class="brand">RUNDO</p><h1>本机任务</h1>
<p>查看任务状态、批准在已登记工作区内执行的操作，或发出取消请求。</p></header>
<form id="connect"><label>本机运行令牌<input id="token" type="password" autocomplete="off" minlength="64" maxlength="64" required></label>
<button>连接</button></form>
<p id="status" role="status" aria-live="polite">未连接</p>
<div id="pulse" role="status" hidden>设备尚未上报</div>
<div class="layout"><aside id="inbox" hidden><h2>任务收件箱</h2><div id="inbox-lanes"></div></aside><div class="workspace">
<form id="submit" hidden><label>任务内容<textarea id="prompt" required maxlength="12000" rows="5"></textarea></label>
<label>执行模式<select id="task-mode"><option value="direct">单兵直连</option><option id="orchestrate-option" value="orchestrate" disabled>智能分派</option></select></label>
<button id="submit-button">提交任务</button></form>
<section id="task" hidden><h2>当前任务</h2><p id="phase"></p>
<div class="actions"><button id="start" type="button">批准执行</button><button id="cancel" type="button">请求取消</button></div>
<p id="read-path" hidden></p><div class="actions" id="read-actions" hidden>
<button id="read-approve" type="button">仅允许这一次读取</button><button id="read-reject" type="button">拒绝读取</button></div>
<h3>会话树</h3><div id="tree"></div>
<form id="followup" hidden><label>后续消息<textarea id="followup-text" maxlength="3000" rows="3" required></textarea></label>
<label>发送方式<select id="followup-mode"><option value="queue">在本轮结束后追加</option><option value="steer">中止本轮并转向</option></select></label>
<button id="followup-submit">提交后续审批</button></form>
<h3>后续审批</h3><div id="followup-list"></div>
<h3>输出</h3><pre id="output" aria-live="polite"></pre>
</section></div></div></main></body></html>`;

export const runtimeCss=`*{box-sizing:border-box}body{margin:0;background:#f6f7f8;color:#1b2430;font:16px/1.55 system-ui,sans-serif}
main{max-width:1100px;margin:auto;padding:32px 20px}#pulse{min-height:32px;padding:4px 10px;border-radius:8px;background:#edf2f6}
.layout{display:grid;grid-template-columns:minmax(175px,27%) minmax(0,1fr);gap:20px;align-items:start}
.layout:has(#inbox[hidden]){grid-template-columns:1fr}.workspace{min-width:0}aside{margin-top:16px;background:white;border:1px solid #dde3ea;border-radius:12px;padding:16px}
aside h3{font-size:.95rem;margin:14px 0 6px}aside button{display:block;width:100%;text-align:left;margin:6px 0}aside [data-lane=attention]{border-left:3px solid #a62038;padding-left:10px}
@media(max-width:680px){.layout{grid-template-columns:1fr}aside{margin-bottom:0}}h1,h2,h3,p{margin:0 0 12px}.brand{letter-spacing:.15em;color:#435569;font-size:.85rem;font-weight:700}
section,form{background:white;margin:16px 0;padding:16px;border:1px solid #dde3ea;border-radius:12px}label{display:block}
input,textarea,select{display:block;width:100%;font:inherit;padding:8px;margin:8px 0 12px;border:1px solid #abb8c7;border-radius:6px}
button{font:inherit;padding:6px 12px;background:#193750;color:white;border:1px solid transparent;border-radius:6px;cursor:pointer}
button:disabled{opacity:.45;cursor:not-allowed}.actions{display:flex;gap:8px;margin-bottom:14px}.actions[hidden]{display:none}
pre{white-space:pre-wrap;overflow-wrap:anywhere;min-height:50px;background:#eef1f5;padding:12px;border-radius:6px}#read-path{overflow-wrap:anywhere}#tree button,#followup-list button{margin-right:8px}#followup-list p{white-space:pre-wrap;overflow-wrap:anywhere}`;

// A browser session keeps its token only in memory and renders provider text via textContent.
export const runtimeJs=String.raw`
const find=id=>document.getElementById(id);
const auth='Bearer rundo-owner-';
const status=find('status'),phase=find('phase'),output=find('output'),readPath=find('read-path');
const submit=find('submit'),taskSection=find('task'),approve=find('start'),cancel=find('cancel'),readActions=find('read-actions');
const followForm=find('followup'),followList=find('followup-list'),tree=find('tree');
let token='',taskId='',task,currentRead,cursor=0,cycle=0,timer,draft,submitting=false,followSubmitting=false,followDraft;
let features={orchestration:false,followups:false},followups=[],nodes=[],treeRevision='',followRevision='';
let inboxConnection=0,inboxTimer,inboxRevision='';
const states={queued:'等待审批',submitting:'等待 Agent 确认',running:'执行中',cancel_requested:'已请求取消',succeeded:'已成功',failed:'已失败',cancelled:'已取消'};
async function call(path,body){
  const response=await fetch(path,{redirect:'error',cache:'no-store',credentials:'omit',headers:{authorization:auth+token,'content-type':'application/json'},
    ...(body&&{method:'POST',body:JSON.stringify(body)})});
  if(!response.ok)throw new Error(String(response.status));
  return response.json();
}
const followStates={pending:'等待审批',approved:'已批准',rejected:'已拒绝',expired:'已过期',claimed:'等待确认',inserted:'已加入当前会话',uncertain:'发送结果不确定'};
function choose(id){
  taskId=id;task=currentRead=followDraft=undefined;followups=[];nodes=[];cursor=0;output.textContent='';
  render();watch();
}
function button(label,callback){
  const node=document.createElement('button');node.type='button';node.textContent=label;node.addEventListener('click',callback);return node;
}
function clearInbox(){
  ++inboxConnection;clearTimeout(inboxTimer);inboxRevision='';
  find('inbox').hidden=true;find('pulse').hidden=true;find('inbox-lanes').replaceChildren();
}
function startInbox(){
  const current=++inboxConnection;
  async function update(){
    if(current!==inboxConnection)return;
    try{
      const [{items},observations]=await Promise.all([call('/v1/runtime/tasks'),
        call('/v1/runtime/devices/leases').catch(error=>{if(error.message==='404')return undefined;throw error;})]);
      if(current!==inboxConnection)return;
      const panel=find('inbox-lanes'),revision=JSON.stringify(items);
      if(revision!==inboxRevision){
        inboxRevision=revision;
        panel.replaceChildren();
        const lanes={attention:'等待人工介入',running:'正在处理',history:'历史任务'};
        const labels={task:'任务审批',read:'文件读取审批',followup:'后续消息审批'};
        for(const [lane,name] of Object.entries(lanes)){
          const rows=items.filter(item=>item.lane===lane);
          if(!rows.length)continue;
          const group=document.createElement('div'),headline=document.createElement('h3');
          group.dataset.lane=lane;headline.textContent=name;group.append(headline);
          for(const item of rows){
            const text=(labels[item.attention]??states[item.state]??'状态未确认')+' · '+item.id.slice(0,8);
            group.append(button(text,()=>choose(item.id)));
          }
          panel.append(group);
        }
        if(!items.length)panel.textContent='还没有任务';
      }
      find('inbox').hidden=false;
      const pulse=find('pulse');
      pulse.hidden=!observations;
      if(observations){
        const ages=observations.devices.map(device=>device.observedAgeMs).filter(age=>age!==null);
        pulse.textContent=ages.length?'最近设备上报：'+Math.floor(Math.min(...ages)/1000)+' 秒前':'设备尚未上报';
      }
    }catch{/* Retain the last acknowledged view; a missed refresh is not an empty inbox. */}
    if(current===inboxConnection)inboxTimer=setTimeout(update,1200);
  }
  void update();
}
function render(){
  taskSection.hidden=!task;
  if(!task)return;
  phase.textContent=states[task.state]??'状态未确认';
  approve.disabled=task.approval?.state!=='pending';
  cancel.disabled=!['queued','submitting','running'].includes(task.state);
  readActions.hidden=readPath.hidden=!currentRead;
  readPath.textContent=currentRead?'允许读取 '+currentRead.path+' ？':'';
  followForm.hidden=!features.followups||task.state!=='running'||task.cancellationRequested;
  const treeKey=JSON.stringify([taskId,nodes]);
  if(treeRevision!==treeKey){
  treeRevision=treeKey;tree.replaceChildren();
  if(nodes[0]?.parentId)tree.append(button('返回父任务',()=>choose(nodes[0].parentId)));
  for(const node of nodes){
    const row=document.createElement('div');
    const marker=(node.depth?'子任务 '+node.depth:'主任务')+' · '+(states[node.state]??'状态未确认');
    if(node.id===taskId)row.textContent=marker+'（当前）';
    else row.append(button(marker,()=>choose(node.id)));
    tree.append(row);
  }
  }
  const followKey=JSON.stringify([taskId,task.state,task.cancellationRequested,followups]);
  if(followRevision!==followKey){
  followRevision=followKey;followList.replaceChildren();
  for(const item of followups){
    const card=document.createElement('div'),label=document.createElement('p'),sample=document.createElement('p');
    label.textContent=(item.mode==='steer'?'转向':'追加')+' · '+(followStates[item.state]??'状态未确认');
    sample.textContent=item.text;
    card.append(label,sample);
    if(item.state==='pending'&&task.state==='running'&&!task.cancellationRequested){
      card.append(button('批准这条后续消息',()=>act('followups/'+item.id+'/approval',{digest:item.digest,decision:'approve'})),
        button('拒绝',()=>act('followups/'+item.id+'/approval',{digest:item.digest,decision:'reject'})));
    }
    followList.append(card);
  }
  }
}
function watch(){
  const ownCycle=++cycle;
  clearTimeout(timer);
  async function tick(){
    const route='/v1/runtime/tasks/'+taskId;
    try{
      const [next,chunks,read,treeResult,updates]=await Promise.all([call(route),call(route+'/output?after='+cursor),
        call(route+'/read-approval').catch(error=>{if(error.message==='404')return undefined;throw error;}),
        call(route+'/tree'),features.followups?call(route+'/followups'):undefined]);
      if(cycle!==ownCycle)return;
      task=next.task;currentRead=read?.ticket;nodes=treeResult.nodes;followups=updates?.items??[];
      for(const chunk of chunks.chunks)output.textContent+=chunk.text;
      cursor=chunks.nextAfter;
      render();
      if(['succeeded','failed','cancelled'].includes(task.state)&&chunks.chunks.length<32&&
        nodes.every(node=>['succeeded','failed','cancelled'].includes(node.state)))return;
    }catch{if(cycle===ownCycle)status.textContent='暂时读不到任务，正在重试。';}
    if(cycle===ownCycle)timer=setTimeout(tick,600);
  }
  if(taskId)void tick();
}
find('connect').addEventListener('submit',async event=>{
  event.preventDefault();
  const value=find('token').value;
  if(!/^[a-f0-9]{64}$/.test(value)){status.textContent='请输入有效的本机令牌。';return;}
  clearInbox();token=value;find('token').value='';submit.hidden=true;draft=undefined;choose('');
  const ownCycle=cycle;
  status.textContent='正在验证本机令牌。';
  try{
    const config=await call('/v1/runtime/tasks/features');
    if(cycle!==ownCycle)return;
    features=config;
    find('orchestrate-option').disabled=!features.orchestration;
    find('task-mode').value='direct';
    submit.hidden=false;status.textContent='已连接';startInbox();
  }catch{if(cycle===ownCycle){token='';status.textContent='未能连接，请核对令牌。';}}
});
submit.addEventListener('submit',async event=>{
  event.preventDefault();
  if(submitting)return;
  const ownCycle=cycle,prompt=find('prompt'),button=find('submit-button');
  // Keep the receipt key for unchanged text after a lost response; a retry must not create another task.
  const mode=find('task-mode').value;
  if(draft?.text!==prompt.value||draft?.mode!==mode)draft={messageId:crypto.randomUUID(),text:prompt.value,mode};
  submitting=true;button.disabled=true;
  try{
    const added=await call('/v1/runtime/tasks',draft);
    if(cycle!==ownCycle)return;
    task=added.task;taskId=task.id;cursor=0;currentRead=draft=followDraft=undefined;followups=[];nodes=[];prompt.value='';output.textContent='';
    status.textContent='已连接';render();watch();
  }catch{if(cycle===ownCycle)status.textContent='无法提交，请核对令牌与任务内容。';}
  finally{submitting=false;button.disabled=false;}
});
followForm.addEventListener('submit',async event=>{
  event.preventDefault();
  if(followSubmitting||!taskId)return;
  const own=taskId,field=find('followup-text'),mode=find('followup-mode').value,button=find('followup-submit');
  if(followDraft?.text!==field.value||followDraft?.mode!==mode)followDraft={requestId:crypto.randomUUID(),text:field.value,mode};
  followSubmitting=true;button.disabled=true;
  try{
    await call('/v1/runtime/tasks/'+own+'/followups',followDraft);
    if(own!==taskId)return;
    followDraft=undefined;field.value='';status.textContent='后续消息等待单独审批。';watch();
  }catch{if(own===taskId)status.textContent='后续消息未确认，请查看任务状态。';}
  finally{followSubmitting=false;button.disabled=false;}
});
async function act(name,body){
  if(!taskId)return;
  const ownCycle=cycle;
  try{await call('/v1/runtime/tasks/'+taskId+'/'+name,body);if(cycle===ownCycle)watch();}
  catch{if(cycle===ownCycle)status.textContent='未确认这次操作，请查看最新状态。';}
}
approve.addEventListener('click',()=>task?.approval&&act('approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'}));
cancel.addEventListener('click',()=>act('cancel',{}));
find('read-approve').addEventListener('click',()=>currentRead&&act('read-approval',{id:currentRead.id,decision:'approve'}));
find('read-reject').addEventListener('click',()=>currentRead&&act('read-approval',{id:currentRead.id,decision:'reject'}));
`.trim();
