export const webTaskProvenanceHtml=`
<section id="task-provenance" hidden aria-labelledby="task-provenance-heading">
<h2 id="task-provenance-heading">任务来源与结果</h2>
<p>只显示 Mock 账本的记录，不显示原文或判断理由。</p>
<button type="button" id="task-provenance-read" disabled>核对来源与结果</button>
<p id="task-provenance-status" role="status"></p>
<dl id="task-provenance-fields" hidden>
<dt>来源</dt><dd id="task-provenance-source"></dd>
<dt>审批</dt><dd id="task-provenance-approval"></dd>
<dt>原执行</dt><dd id="task-provenance-execution"></dd>
<dt>结果</dt><dd id="task-provenance-result"></dd>
</dl></section>`;

export const webTaskProvenanceScript=String.raw`
const provenanceLabels={
  channel:{web:'Web',cli:'命令行',vscode:'VS Code',github:'GitHub',feishu:'飞书',slack:'Slack',telegram:'Telegram'},
  admission:{internal:'本机接单','signed-fixture':'合成渠道接单',child:'子任务','confirmed-plan':'已确认计划',schedule:'模拟巡检'},
  approval:{'not-recorded':'无审批记录',pending:'等待审批',approved:'已批准',rejected:'已拒绝',expired:'已过期',withdrawn:'已撤回'},
  execution:{attached:'已确认原 Mock 执行',unconfirmed:'尚未确认原执行','not-attached':'没有已确认的执行'},
  result:{'not-recorded':'尚无已记录的终态',succeeded:'已完成',failed:'执行失败',cancelled:'已取消'},
};
let provenanceRun,provenanceTask;
function provenanceScope(){return token&&selected?.mockProvenance===true&&selected.id===target.value.trim()?selected.id:undefined;}
function provenanceControls(){
  const available=Boolean(provenanceScope());
  by('task-provenance').hidden=!available;
  by('task-provenance-read').disabled=!available||Boolean(provenanceRun);
}
function clearProvenance(){
  provenanceRun?.abort();provenanceRun=provenanceTask=undefined;
  by('task-provenance').hidden=by('task-provenance-fields').hidden=true;
  for(const key of ['source','approval','execution','result','status'])by('task-provenance-'+key).textContent='';
}
function invalidateProvenance(){
  if(!provenanceTask)return;
  clearProvenance();provenanceControls();
  if(provenanceScope())by('task-provenance-status').textContent='任务记录已刷新，请重新核对。';
}
async function loadProvenance(){
  const id=provenanceScope(),credential=token;
  if(!id||provenanceRun)return;
  clearProvenance();
  const run=new AbortController();provenanceRun=run;provenanceTask=id;provenanceControls();
  const timeout=setTimeout(()=>run.abort(),5000);
  const current=()=>provenanceRun===run&&provenanceScope()===id&&token===credential;
  try{
    const response=await fetch('/v1/mock/tasks/'+id+'/provenance',{headers:{authorization:'Bearer '+credential},
      signal:run.signal,cache:'no-store',redirect:'error',credentials:'omit'});
    if(!current()||run.signal.aborted)return;
    if(!response.ok){
      by('task-provenance-status').textContent=[401,403,404].includes(response.status)?'此任务的追溯记录不可用。':'暂时无法核对来源与结果。';
      return;
    }
    const value=await response.json();
    if(!current()||run.signal.aborted)return;
    if(value?.v!==1||value.mockOnly!==true||!value.source||!value.phases)throw Error('provenance');
    const codes={channel:value.source.channel,admission:value.source.admission,
      approval:value.phases.approval,execution:value.phases.execution,result:value.phases.result};
    if(!Object.entries(codes).every(([key,code])=>typeof code==='string'&&Object.hasOwn(provenanceLabels[key],code)))throw Error('provenance');
    by('task-provenance-source').textContent=provenanceLabels.channel[codes.channel]+' · '+provenanceLabels.admission[codes.admission];
    for(const key of ['approval','execution','result'])by('task-provenance-'+key).textContent=provenanceLabels[key][codes[key]];
    by('task-provenance-fields').hidden=false;
    by('task-provenance-status').textContent='已核对原 Mock 账本记录。';
  }catch{
    if(current())by('task-provenance-status').textContent='暂时无法核对来源与结果。';
  }finally{
    clearTimeout(timeout);
    if(provenanceRun===run){provenanceRun=undefined;provenanceControls();}
  }
}
by('task-provenance-read')?.addEventListener?.('click',loadProvenance);
`;
