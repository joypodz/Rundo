/** Plain browser controller. The button which opens an existing receipt never confirms a start. */
export const mountAcpRetryReviewJs=String.raw`function mountAcpRetryReview(host,initial,request,live,open){
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const add=(tag,text)=>{const e=document.createElement(tag);e.textContent=text;host.append(e);return e;};
  host.replaceChildren();const heading=add('h3','重试原任务'),status=add('p','');
  status.setAttribute('role','status');
  const review=add('pre',''),preview=add('button','预览重试'),confirm=add('button','确认创建待审批重试'),
    recover=add('button','核对建单结果'),show=add('button','查看重试任务');
  for(const b of [preview,confirm,recover,show])b.type='button';
  let busy=false,existing='',stamp=null;
  function state(mode,note){
    status.textContent=note;review.hidden=mode!=='review';preview.hidden=mode==='existing'||mode==='review';
    confirm.hidden=mode!=='review';recover.hidden=mode!=='uncertain';show.hidden=mode!=='existing';
    if(mode!=='review'){stamp=null;review.textContent='';}
  }
  function lock(value){busy=value;for(const b of [preview,confirm,recover,show])b.disabled=value;}
  function received(value){
    if(value?.state!=='existing'||!uuid.test(value.taskId))return false;
    existing=value.taskId;state('existing','已登记对应的重试任务。新任务须独立审批；请查看它的当前状态。');return true;
  }
  async function verify(){
    try{const value=await request('',undefined);if(!live())return;
      if(!received(value))state('uncertain','尚未核实建单结果。可以再次核对，或重新预览；不会自动提交。');
    }catch{if(live())state('uncertain','未能读取重试收据。请稍后核对，不会自动提交。');}
  }
  preview.onclick=async()=>{
    if(!live()||busy)return;lock(true);state('available','正在读取原来批准的提示…');
    try{const x=await request('/preview',{});if(!live()||received(x))return;
      if(x?.state!=='preview'||typeof x.text!=='string'||!x.text.trim()||!Number.isSafeInteger(x.expiresAt)||
        !/^[a-f0-9]{64}$/.test(x.digest)||typeof x.model?.value!=='string')throw Error();
      stamp={action:'create-pending-retry',digest:x.digest,expiresAt:x.expiresAt};
      review.textContent='模型：'+x.model.value+(x.effort?' · 推理：'+x.effort.value:'')+'\n\n'+x.text;
      state('review','将用原来批准的提示和固定模型另建一条任务，不会回滚已有文件修改。确认建单不会启动 Agent。');
    }catch{if(live())state('available','目前不能安全预览，请刷新任务后再试。');}
    finally{if(live())lock(false);}
  };
  confirm.onclick=async()=>{
    if(!live()||busy||!stamp)return;const body=stamp;lock(true);state('uncertain','正在登记新的待审批任务…');
    try{const value=await request('/confirm',body);if(live()&&!received(value))await verify();}
    catch{if(live())await verify();} // Lost POST response: only read the exact source's receipt.
    finally{if(live())lock(false);}
  };
  recover.onclick=async()=>{if(!live()||busy)return;lock(true);try{await verify();}finally{if(live())lock(false);}};
  show.onclick=()=>{if(live()&&!busy&&existing)open(existing);};
  if(!received(initial))state('available','原执行已确认失败并退出。可以先核对是否另建一条待审批任务。');
  return value=>{if(live()&&!busy)received(value);};
}`;
