// The workbench only navigates to an independently owned task. It does not copy commands,
// issue credentials, post messages or submit approval decisions.
export const mountImAssociationJs=String.raw`function mountImAssociation(root,request,choose,button){
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i,names={slack:'Slack',feishu:'飞书'};
  let current='',version=0;
  return function show(id,channel){
    const valid=typeof id==='string'&&uuid.test(id)&&Object.hasOwn(names,channel),key=valid?id+':'+channel:'';
    if(current===key)return;
    current=key;const mine=++version;root.hidden=!valid;root.replaceChildren();if(!valid)return;
    const intro=document.createElement('p'),status=document.createElement('p');
    intro.textContent='仅核对同一登记工作区最近 10 分钟内已标记的任务。不会合并会话、转发内容或沿用审批。';
    status.setAttribute('role','status');
    const path='/v1/runtime/tasks/'+id+'/im-association-preview';
    let open,busy=false;
    function removeOpen(){if(open)open.remove();open=undefined;}
    const fetchCandidate=async()=>{
      const data=await request(path),candidate=data?.candidate;
      if(candidate===null)return null;
      if(!candidate||typeof candidate.taskId!=='string'||!uuid.test(candidate.taskId)||candidate.taskId===id||
        !Object.hasOwn(names,candidate.channel)||candidate.channel===channel)throw Error();
      return {id:candidate.taskId,channel:candidate.channel};
    };
    const lookup=button('查看跨渠道关联候选',async()=>{
      if(mine!==version||busy)return;
      removeOpen();busy=lookup.disabled=true;status.textContent='正在核对…';
      try{
        const found=await fetchCandidate();if(mine!==version)return;
        if(!found){status.textContent='当前没有可核对的唯一候选。';return;}
        status.textContent='原任务：'+names[channel]+' '+id+'；候选任务：'+names[found.channel]+' '+found.id;
        const go=button('打开候选任务',async()=>{
          if(mine!==version||busy||open!==go)return;
          busy=go.disabled=lookup.disabled=true;
          try{
            // A pause, expiry or new close match may have invalidated a displayed candidate.
            const fresh=await fetchCandidate();if(mine!==version)return;
            if(!fresh||fresh.id!==found.id||fresh.channel!==found.channel){
              removeOpen();status.textContent='候选已变化，请重新核对。';return;
            }
            choose(found.id);
          }catch{if(mine===version){removeOpen();status.textContent='无法验证候选，未打开任务。';}}
          finally{if(mine===version)busy=lookup.disabled=go.disabled=false;}
        });
        open=go;root.append(go);
      }catch{if(mine===version)status.textContent='无法核对候选，请检查连接后重试。';}
      finally{if(mine===version)busy=lookup.disabled=false;}
    });
    root.append(intro,lookup,status);
  };
}`;
