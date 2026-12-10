// Render only in the owner workspace. Preview text never goes into a generic task,
// URL, browser storage, notification, or write request.
export const mountPrivateSlackReviewsJs=String.raw`function mountPrivateSlackReviews(section,list,detail,status,request,button){
  const route='/v1/runtime/private-slack-rules';
  const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  const digestPattern=/^[a-f0-9]{64}$/;
  const approvals={pending:'待审批',approved:'已批准',rejected:'已拒绝',expired:'已过期'};
  const states={queued:'未启动',submitting:'等待 Agent 确认',running:'执行中',cancel_requested:'已请求取消',
    succeeded:'已完成',failed:'未完成',cancelled:'已取消'};
  let alive=true,reading=false,writing=false,generation=0,listEpoch=0,revision='',selected='',current;
  const clearDetail=()=>{current=undefined;selected='';++generation;detail.replaceChildren();detail.hidden=true;};
  const clear=()=>{clearDetail();revision='';list.replaceChildren();};
  const entry=x=>x&&typeof x.id==='string'&&idPattern.test(x.id)&&Object.hasOwn(approvals,x.approvalState)&&Object.hasOwn(states,x.state);
  const bounded=(s,n)=>typeof s==='string'&&s.length>0&&s.length<=n;
  const locked=error=>['401','403','404'].includes(error?.message);
  const cell=(tag,text)=>{
    const node=document.createElement(tag);node.textContent=text;return node;
  };
  section.hidden=false;
  async function refresh(){
    if(!alive||reading||writing)return;
    reading=true;const epoch=listEpoch;
    try{
      const {items}=await request(route);
      if(!alive||epoch!==listEpoch)return;
      if(!Array.isArray(items)||items.length>64||!items.every(entry)||new Set(items.map(row=>row.id)).size!==items.length)
        throw new Error('invalid response');
      const next=JSON.stringify(items.map(row=>[row.id,row.state,row.approvalState]));
      section.hidden=false;
      if(next===revision)return;
      revision=next;
      list.replaceChildren();
      for(const row of items){
        const li=document.createElement('li');
        li.append(button(approvals[row.approvalState]+' · '+states[row.state]+' · '+row.id.slice(0,8),()=>{if(revision===next)return open(row.id);}));
        list.append(li);
      }
      if(selected&&!items.some(row=>row.id===selected&&(!current||row.state===current.state&&row.approvalState===current.approvalState)))
        clearDetail();
      if(!status.textContent&&!items.length)status.textContent='没有可查看的 Slack 审核。';
      if(items.length&&['没有可查看的 Slack 审核。','暂时无法读取 Slack 审核。'].includes(status.textContent))status.textContent='';
    }catch(error){
      if(!alive||epoch!==listEpoch)return;
      clear();
      if(locked(error)){section.hidden=true;return;}
      status.textContent='暂时无法读取 Slack 审核。';
    }finally{
      reading=false;
      if(alive&&!writing&&epoch!==listEpoch)void refresh();
    }
  }
  async function open(id){
    if(!alive||writing)return;
    clearDetail();selected=id;const mark=generation;
    status.textContent='正在载入审核快照。';
    try{
      const {review}=await request(route+'/'+id);
      if(!alive||mark!==generation)return;
      if(!entry(review)||review.id!==id||!bounded(review.rawText,12100)||!bounded(review.prompt,12000)||
        !bounded(review.workspace,64)||!bounded(review.approvalId,36)||!idPattern.test(review.approvalId)||
        !bounded(review.actionDigest,64)||!digestPattern.test(review.actionDigest)||
        !Number.isSafeInteger(review.expiresAt)||review.expiresAt<=0||typeof review.canApprove!=='boolean')
        throw new Error('invalid review');
      current=review;
      const {workspace,rawText,prompt,approvalState,canApprove}=review;
      const close=button('关闭审核',()=>{if(!alive||mark!==generation||writing)return;clearDetail();status.textContent='';});
      const nodes=[cell('h4','Slack 私有规则审核'),cell('p','登记工作区：'+workspace+' · '+approvals[approvalState]),
        cell('h5','Slack 签名消息原文'),cell('pre',rawText),cell('h5','实际首轮提示（含规则）'),cell('pre',prompt)];
      if(['succeeded','failed'].includes(review.state)&&bounded(review.summary,512)&&new TextEncoder().encode(review.summary).byteLength<=512)
        nodes.push(cell('h5','已确认的运行摘要'),cell('pre',review.summary));
      nodes.push(close);
      if(approvalState==='pending'&&review.expiresAt>Date.now()){
        const reject=button('拒绝执行',()=>decide('reject'));
        if(canApprove)nodes.push(button('批准此快照，启动本机 Agent',()=>decide('approve')));
        else nodes.push(cell('p','本机登记当前与审核快照不匹配，不能批准。'));
        nodes.push(reject);
      }
      detail.replaceChildren(...nodes);detail.hidden=false;status.textContent='';
      async function decide(decision){
        if(!alive||writing||mark!==generation||current!==review||review.expiresAt<=Date.now()||
          approvalState!=='pending'||decision==='approve'&&!canApprove)return;
        writing=true;++listEpoch;clearDetail();status.textContent='正在提交决定。';
        try{
          const ack=await request(route+'/'+id+'/decision',{approvalId:review.approvalId,actionDigest:review.actionDigest,decision});
          if(alive)status.textContent=ack?.recorded===true?'已记录审核决定。':'未确认审核决定，请重新打开快照核对。';
        }catch(error){
          if(alive){
            if(locked(error)){clear();section.hidden=true;}
            status.textContent='未确认审核决定，请重新打开快照核对。';
          }
        }finally{
          writing=false;
          if(alive){revision='';void refresh();}
        }
      }
    }catch(error){
      if(!alive||mark!==generation)return;
      clearDetail();
      if(error?.message==='401'||error?.message==='403'){clear();section.hidden=true;}
      status.textContent='无法打开此审核。';
    }
  }
  return {refresh,close(){alive=false;clear();status.textContent='';section.hidden=true;}};
}`;
