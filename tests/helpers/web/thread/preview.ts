export const webThreadPreviewHtml=`
<section aria-labelledby="thread-preview-heading"><h2 id="thread-preview-heading">Mock 原线程状态</h2>
<p>按模拟渠道与原线程查看待审批、待领取和待核对的回执。只读，不会发送或确认任何消息。</p>
<form id="thread-preview-form" autocomplete="off">
<label for="thread-preview-provider">模拟渠道</label>
<select id="thread-preview-provider"><option value="slack">Slack</option><option value="feishu">飞书</option><option value="telegram">Telegram</option><option value="github">GitHub（模拟）</option></select>
<label for="thread-preview-id">原线程标识</label>
<input id="thread-preview-id" maxlength="128" required spellcheck="false">
<button id="thread-preview-submit" disabled type="submit">查询本机原线程</button></form>
<div id="thread-preview-receipts"><pre id="thread-preview-output" aria-live="polite"></pre></div>
<form id="thread-result-form" autocomplete="off">
<label for="thread-result-task">飞书或 Slack 已结束的 Mock 任务 ID</label>
<input id="thread-result-task" maxlength="36" spellcheck="false" required>
<button id="thread-result-open" disabled type="submit">查看原线程模拟结果</button></form>
<button id="thread-result-download" disabled type="button">下载私有模拟附件</button>
<pre id="thread-result-output" aria-live="polite"></pre></section>`;

export const webThreadPreviewScript=String.raw`
const threadProvider=by('thread-preview-provider'),threadInput=by('thread-preview-id');
const threadReceiptView=inboxView?globalThis.rundoInboxView.mountThreadReceipts?.(by('thread-preview-receipts')):null;
let threadPreviewEpoch=0;
function renderThreadPreview(value){
  const taskState={succeeded:'已成功',failed:'已失败',cancelled:'已取消'};
  if(threadReceiptView){
    const groups=value?[
      {label:'待审批',rows:value.待审批.map(row=>row.taskId+' · 审批截止 '+new Date(row.expiresAt).toISOString())},
      {label:'本机待领取',rows:value.本机待领取.map(row=>row.taskId+' · '+taskState[row.state])},
      {label:'需人工核对',rows:value.需人工核对.map(row=>row.taskId+' · '+taskState[row.state]+' · 尝试 '+row.attempts+' 次')},
    ]:[];
    threadReceiptView.render({groups});return;
  }
  by('thread-preview-output').textContent=value?JSON.stringify(value,null,2):'';
}
function clearThreadPreview(){threadPreviewEpoch++;renderThreadPreview(undefined);}
function threadPreviewPanelChange(name){if(name!=='nodes')clearThreadPreview();}
const threadProviders=new Set(['slack','feishu','telegram','github']);
function threadPreviewQuery(){
  const provider=threadProvider.value,id=threadInput.value.trim();
  return threadProviders.has(provider)&&/^[A-Za-z0-9_.:-]{1,128}$/.test(id)?{provider,id}:null;
}
const resultTask=by('thread-result-task'),resultOutput=by('thread-result-output');
let threadAttachment,threadResultEpoch=0;
function resultQuery(){
  const target=threadPreviewQuery(),taskId=resultTask.value.trim();
  return target&&['slack','feishu'].includes(target.provider)&&uuid.test(taskId)?{...target,taskId}:null;
}
const resultKey=target=>JSON.stringify([target?.provider,target?.id,target?.taskId]);
const resultPath=target=>'/v1/mock/channels/'+target.provider+'/tasks/'+target.taskId+'/result';
const resultArgs=target=>'?thread='+encodeURIComponent(target.id);
function threadPreviewControls(ready){
  by('thread-preview-submit').disabled=!(ready&&threadPreviewQuery());
  by('thread-result-open').disabled=!(ready&&resultQuery());
  by('thread-result-download').disabled=!(ready&&threadAttachment&&threadAttachment.key===resultKey(resultQuery()));
}
function clearThreadResult(){threadResultEpoch++;threadAttachment=undefined;resultOutput.textContent='';}
function resetThreadPreview(){threadProvider.value='slack';threadInput.value=resultTask.value='';clearThreadPreview();clearThreadResult();}
for(const input of [threadProvider,threadInput,resultTask])input.addEventListener('input',()=>{
  if(input!==resultTask)clearThreadPreview();
  clearThreadResult();controls();
});
by('thread-preview-form').addEventListener('submit',event=>{
  event.preventDefault();
  const target=threadPreviewQuery();
  if(!target)return;
  return act(async run=>{
    clearThreadPreview();
    const epoch=threadPreviewEpoch,active=()=>epoch===threadPreviewEpoch&&
      threadPreviewQuery()?.id===target.id&&threadPreviewQuery()?.provider===target.provider;
    let result;
    try{
      const cap=await request(run,'/v1/mock/capabilities');
      if(!active())return '已离开原线程状态或更改查询。';
      if(cap?.mode!=='mock-only'||cap.realProviders!==false||cap.local?.channelFixture!==true)
        return '当前预览未开启模拟渠道。';
      if(target.provider==='github'&&cap.local.githubFixture!==true)
        return '当前预览未开启 GitHub 模拟渠道。';
      result=await request(run,'/v1/mock/channels/'+target.provider+'/preview?thread='+encodeURIComponent(target.id));
    }catch(error){if(!active())return '已离开原线程状态或更改查询。';throw error;}
    if(!active())return '已离开原线程状态或更改查询。';
    if(result?.v!==1||result.mockOnly!==true||result.provider!==target.provider||result.thread!==target.id)throw Error('thread preview');
    const meta=(rows,limit,project)=>{
      if(!Array.isArray(rows)||rows.length>limit)throw Error('thread rows');
      return rows.map(row=>{
        if(!row||typeof row.taskId!=='string'||!uuid.test(row.taskId))throw Error('task id');
        return {taskId:row.taskId,...project(row)};
      });
    };
    const pending=meta(result.pending,25,row=>{
      if(!Number.isSafeInteger(row.expiresAt)||row.expiresAt<1||row.expiresAt>8_640_000_000_000_000)throw Error('expiry');
      return {expiresAt:row.expiresAt};
    });
    const ready=meta(result.ready,50,row=>{
      if(!terminal.has(row.state))throw Error('receipt');
      return {state:row.state};
    });
    const review=meta(result.review,50,row=>{
      if(!terminal.has(row.taskState)||!Number.isSafeInteger(row.attempts)||row.attempts<1||row.attempts>100)
        throw Error('review');
      return {state:row.taskState,attempts:row.attempts};
    });
    renderThreadPreview({待审批:pending,本机待领取:ready,需人工核对:review});
    return pending.length+ready.length+review.length?'已读取原线程 Mock 状态，没有发送消息。':'此原线程没有待处理的 Mock 状态。';
  });
});
by('thread-result-form').addEventListener('submit',event=>{
  event.preventDefault();
  const target=resultQuery();if(!target)return;
  const key=resultKey(target);
  return act(async run=>{
    clearThreadResult();
    const epoch=threadResultEpoch;
    const result=await request(run,resultPath(target)+resultArgs(target));
    if(epoch!==threadResultEpoch||key!==resultKey(resultQuery()))return '原线程或任务已更改。';
    if(result?.v!==1||result.mockOnly!==true||result.taskId!==target.taskId||!['succeeded','failed'].includes(result.state))
      throw Error('thread result scope');
    const value=result.result;
    if(value?.kind==='inline'&&typeof value.text==='string'&&[...value.text].length<=4000){
      resultOutput.textContent=value.text;
    }else{
      const path=resultPath(target)+'/attachment'+resultArgs(target);
      if(value?.kind!=='attachment'||!['result.log','result.diff'].includes(value.name)||value.path!==path||
        !Number.isSafeInteger(value.bytes)||value.bytes<4001||value.bytes>48000)throw Error('thread attachment');
      threadAttachment={key,path,name:value.name,bytes:value.bytes};
      resultOutput.textContent=value.name+' · '+value.bytes+' 字节（私有附件）';
    }
    return '已读取原线程模拟结果，没有发送消息。';
  });
});
by('thread-result-download').addEventListener('click',()=>{
  const chosen=threadAttachment;
  if(!chosen||chosen.key!==resultKey(resultQuery()))return;
  return act(async run=>{
    const response=await fetch(chosen.path,{signal:run.signal,headers:{authorization:'Bearer '+token},
      redirect:'error',credentials:'omit',cache:'no-store'});
    if(!response.ok||response.headers.get('content-disposition')!=='attachment; filename="'+chosen.name+'"'||
      !response.headers.get('content-type')?.startsWith('text/plain')||!response.body)throw Error('thread attachment unavailable');
    const reader=response.body.getReader(),chunks=[];let total=0;
    try{
      while(true){
        const chunk=await reader.read();
        if(chunk.done)break;
        total+=chunk.value.byteLength;
        if(total>chosen.bytes)throw Error('thread attachment too large');chunks.push(chunk.value);
      }
    }finally{await reader.cancel().catch(()=>{});}
    if(total!==chosen.bytes)throw Error('thread attachment incomplete');
    if(operation!==run||run.signal.aborted||chosen!==threadAttachment||chosen.key!==resultKey(resultQuery()))
      return '原线程或任务已更改，未下载。';
    const url=URL.createObjectURL(new Blob(chunks,{type:'text/plain;charset=utf-8'}));
    const link=document.createElement('a');link.href=url;link.download=chosen.name;
    try{link.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
    return '已发起私有模拟附件下载，没有发送消息。';
  });
});
`;
