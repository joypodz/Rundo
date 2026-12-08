export const webChildLogHtml=`
<section id="child-log" hidden aria-labelledby="child-log-heading">
<h4 id="child-log-heading">子任务合成日志</h4>
<p>按原序号续读，只显示 Mock 测试事件。不是终端输出，不执行任何命令。</p>
<button type="button" id="child-log-open">读取合成日志</button>
<p id="child-log-status" role="status"></p>
<pre id="child-log-records" aria-label="当前子任务的合成日志"></pre>
</section>`;

export const webChildLogScript=String.raw`
const childLogLabels=Object.freeze({
  queued:'Mock 子任务已登记',attaching:'等待确认原 Mock 执行',running:'已确认原 Mock 执行',
  'cancel-request':'已请求停止，尚未确认',cancelled:'Mock 已确认停止',success:'Mock 已确认完成',
  failure:'Mock 执行已报告失败','review-wait':'等待子任务的独立审批','review-approved':'子任务获准启动',
  'review-rejected':'子任务启动被拒绝','review-expired':'子任务审批已过期','review-withdrawn':'子任务审批已撤回',
});
let childLogRun,childLogOwner,childLogCursor=0,childLogRows=[],childLogDirty=false;
function childLogScope(){
  return token&&selected?.mockChildLog===true&&selected.id===target.value.trim()?selected.id:undefined;
}
function childLogControls(){
  const id=childLogScope(),section=by('child-log'),button=by('child-log-open');
  section.hidden=!id;button.disabled=!id||Boolean(childLogRun);
  button.textContent=childLogOwner===id&&childLogOwner?'续读合成日志':'读取合成日志';
}
function clearChildLog(){
  childLogRun?.abort();childLogRun=childLogOwner=undefined;childLogCursor=0;childLogRows=[];childLogDirty=false;
  by('child-log-status').textContent='';by('child-log-records').textContent='';
  // The caller may not yet have committed the next selected task. Hide synchronously.
  by('child-log').hidden=true;
}
async function readChildLog(fromFollow=false){
  const id=childLogScope(),credential=token;
  if(!id||fromFollow&&childLogOwner!==id)return;
  if(childLogRun){if(fromFollow)childLogDirty=true;return;}
  if(childLogOwner!==id){clearChildLog();childLogOwner=id;}
  const run=new AbortController();childLogRun=run;childLogControls();
  const at=childLogCursor,timeout=setTimeout(()=>run.abort(),5000);
  try{
    const response=await fetch('/v1/mock/tasks/'+id+'/child-log?after='+at,{
      headers:{authorization:'Bearer '+credential},signal:run.signal,
      cache:'no-store',redirect:'error',credentials:'omit',
    });
    if(!response.ok){const error=Error('log response');error.status=response.status;throw error;}
    const result=await response.json();
    if(childLogRun!==run||run.signal.aborted||token!==credential||childLogScope()!==id)return;
    if(result?.v!==1||result.synthetic!==true||!Array.isArray(result.entries)||result.entries.length>20||
      typeof result.hasMore!=='boolean'||(result.hasMore&&result.entries.length!==20))throw Error('log');
    let cursor=at;
    const page=[];
    for(const row of result.entries){
      if(!row||!Number.isSafeInteger(row.seq)||row.seq!==cursor+1||typeof row.code!=='string'||
        !Object.hasOwn(childLogLabels,row.code))throw Error('log record');
      page.push('#'+row.seq+' '+childLogLabels[row.code]);cursor=row.seq;
    }
    if(result.nextAfter!==cursor)throw Error('log cursor');
    childLogCursor=cursor;childLogRows=[...childLogRows,...page].slice(-40);
    by('child-log-records').textContent=childLogRows.join('\n');
    by('child-log-status').textContent=result.hasMore?'仍有较早记录等待续读。':childLogRows.length?'已读到当前合成日志末尾。':'暂无合成日志。';
  }catch(error){
    if(childLogRun!==run||token!==credential||childLogScope()!==id)return;
    if([401,404].includes(error.status)){clearChildLog();return;}
    by('child-log-status').textContent='未取得合成日志，原游标保留。';
  }finally{
    clearTimeout(timeout);
    if(childLogRun===run){
      childLogRun=undefined;childLogControls();
      if(childLogDirty){childLogDirty=false;void readChildLog(true);}
    }
  }
}
by('child-log-open')?.addEventListener?.('click',()=>readChildLog());
`;
