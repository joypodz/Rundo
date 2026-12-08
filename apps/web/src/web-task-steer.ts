export const webTaskSteerHtml=`
<section aria-labelledby="steer-heading"><h2 id="steer-heading">运行中任务转向</h2>
<p>只向当前运行中的 Mock 任务提交显式指令。确认丢失时会显示待核对，不会自动重放。</p>
<button id="steer-list" disabled>读取转向记录</button>
<form id="steer-form" autocomplete="off">
<label for="steer-text">Mock 补充指令</label><textarea id="steer-text" maxlength="1000" rows="2" required></textarea>
<button id="steer-send" type="submit" disabled>提交 Mock 转向</button>
</form><pre id="steer-output" aria-label="转向记录状态"></pre>
<form id="steer-review-form" hidden autocomplete="off">
<label for="steer-review-choice">待核对的转向</label><select id="steer-review-choice"></select>
<p>放弃后不再发送这条指令，也不代表撤销了对端动作。</p>
<button id="steer-review-dismiss" type="submit" disabled>放弃这条未确认指令</button>
</form></section>`;

export const webTaskSteerScript=String.raw`
let steerSupported=false,steerDraft,steerReviewDraft;
let steerReviewChoices=new Map();
const steerStates=new Set(['pending','sending','review','acknowledged','cancelled','dismissed']);
function clearSteerReviews(){
  steerReviewChoices=new Map();
  by('steer-review-choice').textContent='';by('steer-review-choice').value='';
  by('steer-review-form').hidden=true;
}
function resetSteering(){
  steerReviewDraft=undefined;clearSteerReviews();
  steerSupported=false;steerDraft=undefined;by('steer-text').value='';by('steer-output').textContent='';
}
function steerControls(current){
  by('steer-list').disabled=!current;
  by('steer-send').disabled=!(current&&steerSupported&&selected?.state==='running');
  by('steer-review-dismiss').disabled=!(current&&steerSupported&&selected?.state==='running'&&
    steerReviewChoices.has(by('steer-review-choice').value));
}
async function readSteering(run,id,check){
  if(check){
    const capability=await request(run,'/v1/mock/capabilities');
    steerSupported=capability?.mode==='mock-only'&&capability.realProviders===false&&capability.driver?.steering===true;
    if(!steerSupported){by('steer-output').textContent='';clearSteerReviews();return '当前预览未启用模拟转向。';}
  }
  const {requests,reviews=[],reviewDismissalSupported}=await request(run,path(id)+'/steering');
  if(chosenTask()!==id)throw Error('stale steering');
  if(!Array.isArray(requests)||requests.length>8||
    !requests.every(item=>item&&uuid.test(item.id)&&steerStates.has(item.state)))throw Error('steering');
  if(!Array.isArray(reviews)||reviews.length>8||new Set(reviews.map(item=>item?.id)).size!==reviews.length||
    !reviews.every(item=>item&&uuid.test(item.id)&&typeof item.digest==='string'&&digest.test(item.digest)&&
      requests.some(row=>row.id===item.id&&row.state==='review')))throw Error('steering review');
  by('steer-output').textContent=JSON.stringify(requests.map(({id,state})=>({id,state})),null,2);
  clearSteerReviews();
  const select=by('steer-review-choice');
  for(const item of reviews){
    steerReviewChoices.set(item.id,item.digest);
    const option=document.createElement('option');option.value=item.id;option.textContent=item.id;select.append(option);
  }
  if(reviews.length){select.value=reviews[0].id;by('steer-review-form').hidden=false;}
  if(reviewDismissalSupported===false&&requests.some(row=>row.state==='review'))
    return '有待人工核对的指令，不会重发；当前 PostgreSQL 预览不能在此放弃复核。';
  return '已读取转向状态。';
}
by('steer-list').addEventListener('click',()=>{
  const id=chosenTask();if(!id)return;
  return act(run=>readSteering(run,id,true));
});
by('steer-form').addEventListener('submit',event=>{
  event.preventDefault();
  const id=chosenTask(),text=by('steer-text').value.trim();
  if(!id||!steerSupported||selected?.state!=='running'||!text||text.length>1000)return;
  return act(async run=>{
    const fingerprint=JSON.stringify([id,text]);
    if(steerDraft?.fingerprint!==fingerprint)steerDraft={fingerprint,requestId:crypto.randomUUID()};
    const saved=await request(run,path(id)+'/steering','POST',{requestId:steerDraft.requestId,text});
    if(!uuid.test(saved?.id)||typeof saved.duplicate!=='boolean')throw Error('steering');
    steerDraft=undefined;by('steer-text').value='';
    await readSteering(run,id,false);
    return '转向已入账；是否接收请看记录，不会把未确认当成完成。';
  });
});
by('steer-review-choice').addEventListener('change',controls);
by('steer-review-form').addEventListener('submit',event=>{
  event.preventDefault();
  const taskId=chosenTask(),id=by('steer-review-choice').value,proof=steerReviewChoices.get(id);
  if(!taskId||!steerSupported||selected?.state!=='running'||!proof||operation)return;
  const binding=JSON.stringify([taskId,id,proof]);
  if(steerReviewDraft?.binding!==binding){
    if(!window.confirm('放弃所选的未确认指令？不会重发，也不会撤销对端可能已经执行的动作。'))return;
    steerReviewDraft={binding,requestId:crypto.randomUUID()};
  }
  return act(async run=>{
    const saved=await request(run,path(taskId)+'/steering/review-dismiss','POST',{id,requestId:steerReviewDraft.requestId,digest:proof});
    if(chosenTask()!==taskId||saved?.id!==id||saved.state!=='dismissed'||typeof saved.duplicate!=='boolean')
      throw Error('stale steering review');
    steerReviewDraft=undefined;clearSteerReviews();
    await readSteering(run,taskId,false);
    return '已放弃该项复核，不会重发；对端是否执行仍未确认。';
  });
});
`;
