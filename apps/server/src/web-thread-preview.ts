export const webThreadPreviewHtml=`
<section aria-labelledby="thread-preview-heading"><h2 id="thread-preview-heading">Mock 原线程状态</h2>
<p>按模拟渠道与原线程查看待审批、待领取和待核对的回执。只读，不会发送或确认任何消息。</p>
<form id="thread-preview-form" autocomplete="off">
<label for="thread-preview-provider">模拟渠道</label>
<select id="thread-preview-provider"><option value="slack">Slack</option><option value="feishu">飞书</option><option value="telegram">Telegram</option></select>
<label for="thread-preview-id">原线程标识</label>
<input id="thread-preview-id" maxlength="128" required spellcheck="false">
<button id="thread-preview-submit" disabled type="submit">查询本机原线程</button></form>
<pre id="thread-preview-output"></pre></section>`;

export const webThreadPreviewScript=String.raw`
const threadProvider=by('thread-preview-provider'),threadInput=by('thread-preview-id'),threadOutput=by('thread-preview-output');
const threadProviders=new Set(['slack','feishu','telegram']);
function threadPreviewQuery(){
  const provider=threadProvider.value,id=threadInput.value.trim();
  return threadProviders.has(provider)&&/^[A-Za-z0-9_.:-]{1,128}$/.test(id)?{provider,id}:null;
}
function threadPreviewControls(ready){by('thread-preview-submit').disabled=!(ready&&threadPreviewQuery());}
function resetThreadPreview(){threadProvider.value='slack';threadInput.value='';threadOutput.textContent='';}
for(const input of [threadProvider,threadInput])input.addEventListener('input',()=>{threadOutput.textContent='';controls();});
by('thread-preview-form').addEventListener('submit',event=>{
  event.preventDefault();
  const target=threadPreviewQuery();
  if(!target)return;
  return act(async run=>{
    threadOutput.textContent='';
    const cap=await request(run,'/v1/mock/capabilities');
    if(cap?.mode!=='mock-only'||cap.realProviders!==false||cap.local?.channelFixture!==true)
      return '当前预览未开启模拟渠道。';
    const result=await request(run,'/v1/mock/channels/'+target.provider+'/preview?thread='+encodeURIComponent(target.id));
    if(result?.v!==1||result.mockOnly!==true||result.provider!==target.provider||result.thread!==target.id)throw Error('thread preview');
    if(threadPreviewQuery()?.id!==target.id||threadPreviewQuery()?.provider!==target.provider)return '线程已更改，请重新查询。';
    const meta=(rows,limit,project)=>{
      if(!Array.isArray(rows)||rows.length>limit)throw Error('thread rows');
      return rows.map(row=>{
        if(!row||typeof row.taskId!=='string'||!uuid.test(row.taskId))throw Error('task id');
        return {taskId:row.taskId,...project(row)};
      });
    };
    const pending=meta(result.pending,25,row=>{
      if(!Number.isSafeInteger(row.expiresAt)||row.expiresAt<1)throw Error('expiry');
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
    threadOutput.textContent=JSON.stringify({待审批:pending,本机待领取:ready,需人工核对:review},null,2);
    return pending.length+ready.length+review.length?'已读取原线程 Mock 状态，没有发送消息。':'此原线程没有待处理的 Mock 状态。';
  });
});
`;
