export const runtimeHtml=`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rundo 本机任务</title><link rel="stylesheet" href="/runtime/runtime.css"><script type="module" src="/runtime/runtime.js"></script>
</head><body><main><header><p class="brand">RUNDO</p><h1>本机任务</h1>
<p>查看任务状态、批准在已登记工作区内执行的操作，或发出取消请求。</p></header>
<form id="connect"><label>本机运行令牌<input id="token" type="password" autocomplete="off" minlength="64" maxlength="64" required></label>
<button>连接</button></form>
<p id="status" role="status" aria-live="polite">未连接</p>
<form id="submit" hidden><label>任务内容<textarea id="prompt" required maxlength="12000" rows="5"></textarea></label>
<button id="submit-button">提交任务</button></form>
<section id="task" hidden><h2>当前任务</h2><p id="phase"></p>
<div class="actions"><button id="start" type="button">批准执行</button><button id="cancel" type="button">请求取消</button></div>
<p id="read-path" hidden></p><div class="actions" id="read-actions" hidden>
<button id="read-approve" type="button">仅允许这一次读取</button><button id="read-reject" type="button">拒绝读取</button></div>
<h3>输出</h3><pre id="output" aria-live="polite"></pre>
</section></main></body></html>`;

export const runtimeCss=`*{box-sizing:border-box}body{margin:0;background:#f6f7f8;color:#1b2430;font:16px/1.55 system-ui,sans-serif}
main{max-width:720px;margin:auto;padding:32px 20px}h1,h2,h3,p{margin:0 0 12px}.brand{letter-spacing:.15em;color:#435569;font-size:.85rem;font-weight:700}
section,form{background:white;margin:16px 0;padding:16px;border:1px solid #dde3ea;border-radius:12px}label{display:block}
input,textarea{display:block;width:100%;font:inherit;padding:8px;margin:8px 0 12px;border:1px solid #abb8c7;border-radius:6px}
button{font:inherit;padding:6px 12px;background:#193750;color:white;border:1px solid transparent;border-radius:6px;cursor:pointer}
button:disabled{opacity:.45;cursor:not-allowed}.actions{display:flex;gap:8px;margin-bottom:14px}.actions[hidden]{display:none}
pre{white-space:pre-wrap;overflow-wrap:anywhere;min-height:50px;background:#eef1f5;padding:12px;border-radius:6px}#read-path{overflow-wrap:anywhere}`;

// A browser session keeps its token only in memory and renders provider text via textContent.
export const runtimeJs=String.raw`
const find=id=>document.getElementById(id);
const auth='Bearer rundo-owner-';
const status=find('status'),phase=find('phase'),output=find('output'),readPath=find('read-path');
const submit=find('submit'),taskSection=find('task'),approve=find('start'),cancel=find('cancel'),readActions=find('read-actions');
let token='',taskId='',task,currentRead,cursor=0,cycle=0,timer,draft,submitting=false;
const states={queued:'等待审批',submitting:'等待 Agent 确认',running:'执行中',cancel_requested:'已请求取消',succeeded:'已成功',failed:'已失败',cancelled:'已取消'};
async function call(path,body){
  const response=await fetch(path,{redirect:'error',cache:'no-store',credentials:'omit',headers:{authorization:auth+token,'content-type':'application/json'},
    ...(body&&{method:'POST',body:JSON.stringify(body)})});
  if(!response.ok)throw new Error(String(response.status));
  return response.json();
}
function render(){
  taskSection.hidden=!task;
  if(!task)return;
  phase.textContent=states[task.state]??'状态未确认';
  approve.disabled=task.approval?.state!=='pending';
  cancel.disabled=!['queued','submitting','running'].includes(task.state);
  readActions.hidden=readPath.hidden=!currentRead;
  readPath.textContent=currentRead?'允许读取 '+currentRead.path+' ？':'';
}
function watch(){
  const ownCycle=++cycle;
  clearTimeout(timer);
  async function tick(){
    const route='/v1/runtime/tasks/'+taskId;
    try{
      const [next,chunks,read]=await Promise.all([call(route),call(route+'/output?after='+cursor),
        call(route+'/read-approval').catch(error=>{if(error.message==='404')return undefined;throw error;})]);
      if(cycle!==ownCycle)return;
      task=next.task;currentRead=read?.ticket;
      for(const chunk of chunks.chunks)output.textContent+=chunk.text;
      cursor=chunks.nextAfter;
      render();
      if(['succeeded','failed','cancelled'].includes(task.state)&&chunks.chunks.length<32)return;
    }catch{if(cycle===ownCycle)status.textContent='暂时读不到任务，正在重试。';}
    if(cycle===ownCycle)timer=setTimeout(tick,600);
  }
  if(taskId)void tick();
}
find('connect').addEventListener('submit',event=>{
  event.preventDefault();
  const value=find('token').value;
  if(!/^[a-f0-9]{64}$/.test(value)){status.textContent='请输入有效的本机令牌。';return;}
  token=value;find('token').value='';submit.hidden=false;
  status.textContent='令牌已输入，提交任务后验证。';
  taskId='';task=currentRead=draft=undefined;cursor=0;output.textContent='';render();watch();
});
submit.addEventListener('submit',async event=>{
  event.preventDefault();
  if(submitting)return;
  const ownCycle=cycle,prompt=find('prompt'),button=find('submit-button');
  // Keep the receipt key for unchanged text after a lost response; a retry must not create another task.
  if(draft?.text!==prompt.value)draft={messageId:crypto.randomUUID(),text:prompt.value};
  submitting=true;button.disabled=true;
  try{
    const added=await call('/v1/runtime/tasks',draft);
    if(cycle!==ownCycle)return;
    task=added.task;taskId=task.id;cursor=0;currentRead=draft=undefined;prompt.value='';output.textContent='';
    status.textContent='已连接';render();watch();
  }catch{if(cycle===ownCycle)status.textContent='无法提交，请核对令牌与任务内容。';}
  finally{submitting=false;button.disabled=false;}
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
