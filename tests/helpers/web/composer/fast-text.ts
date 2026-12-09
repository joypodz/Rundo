export const webComposerFastTextHtml=`
<details id="composer-fast-options">
<summary>只处理这段短文本（不提交任务）</summary>
<p>只对当前输入做固定的本机文本操作，不会分派任务、读取引用、调用模型或创建沙盒。结果不改写草稿。</p>
<label for="composer-fast-operation">短文本操作</label>
<select id="composer-fast-operation"><option value="count">字数、行数和字节数</option><option value="trim-lines">删除行尾空白</option></select>
<button id="composer-fast-run" type="button" disabled>处理当前文本</button>
<pre id="composer-fast-output" aria-label="本机文本处理结果" aria-live="polite"></pre>
</details>`;

export const webComposerFastTextScript=String.raw`
function resetComposerFastText(){
  by('composer-fast-options').open=false;by('composer-fast-output').textContent='';
  by('composer-fast-operation').value='count';
}
function composerFastTextControls(ready){by('composer-fast-run').disabled=!ready;}
async function computeMockText(run,operation,text){
  const answer=await request(run,'/v1/mock/fast-text','POST',{v:1,operation,text});
  if(answer?.v!==1||answer.modelCalled!==false||answer.sandboxAllocated!==false||answer.lane!=='mock-text-only')throw Error('fast');
  const result=answer.result;
  if(operation==='count'){
    const counters=['codePoints','lines','bytes'];
    if(!result||!counters.every(key=>Number.isSafeInteger(result[key])&&result[key]>=0&&result[key]<=8000))throw Error('text');
    return JSON.stringify({codePoints:result.codePoints,lines:result.lines,bytes:result.bytes},null,2);
  }
  if(operation!=='trim-lines'||typeof result?.text!=='string'||result.text.length>2000)throw Error('text');
  return result.text;
}
function clearComposerFastTextResult(){by('composer-fast-output').textContent='';}
by('composer-fast-run').addEventListener('click',()=>{
  if(!token||operation)return;
  const text=prompt.value,kind=by('composer-fast-operation').value;
  clearComposerFastTextResult();
  if(draft){
    status.textContent='尚有任务提交未确认。请先用原方式确认，不会改走短文本。';return;
  }
  if(!text||text.length>2000||!['count','trim-lines'].includes(kind)){
    status.textContent='本机短文本只接受不超过 2,000 字符的输入。';return;
  }
  return act(async run=>{
    const cap=await request(run,'/v1/mock/capabilities');
    if(cap?.v!==1||cap.mode!=='mock-only'||cap.realProviders!==false||cap.local?.fastText!==true)
      return '此实例没有开启本机短文本；未处理或提交草稿。';
    if(prompt.value!==text||by('composer-fast-operation').value!==kind)throw Error('stale text');
    const result=await computeMockText(run,kind,text);
    if(prompt.value!==text||by('composer-fast-operation').value!==kind)throw Error('stale text');
    by('composer-fast-output').textContent=result;
    return '已处理本机文本。没有提交任务，也没有改写草稿。';
  });
});
`;
