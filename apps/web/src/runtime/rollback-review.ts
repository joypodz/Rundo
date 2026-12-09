// The shared widget is a byte-stable asset fragment, independent of TypeScript emit and Vite.
export const mountRollbackReviewJs=String.raw`function mountRollbackReview(container,request,active){
  const button=(label)=>{
    const node=document.createElement('button');node.type='button';node.textContent=label;return node;
  };
  const preview=button('预览回滚'),apply=button('确认回滚这些文件'),dismiss=button('收起预览');
  const details=document.createElement('section'),description=document.createElement('p'),files=document.createElement('ul');
  const status=document.createElement('p');status.setAttribute('role','status');
  description.textContent='这会撤销所列文件中的本次任务修改。预览后若工作区有变化，将拒绝执行。';
  details.hidden=true;apply.hidden=true;
  details.append(description,files,apply,dismiss);container.append(preview,details,status);
  let confirmed,busy=false,done=false;
  const live=()=>container.isConnected&&active();
  function reset(){
    confirmed=undefined;details.hidden=true;apply.hidden=true;files.replaceChildren();
  }
  function pending(value){
    busy=value;preview.disabled=apply.disabled=dismiss.disabled=value||done;
  }
  dismiss.addEventListener('click',()=>{
    if(!live()||busy)return;
    reset();status.textContent='';preview.focus();
  });
  preview.addEventListener('click',async()=>{
    if(!live()||busy||done)return;
    reset();pending(true);status.textContent='正在读取回滚范围…';
    try{
      const result=await request('preview',{});
      if(!live())return;
      if(typeof result?.confirmation!=='string'||!/^[a-f0-9]{64}$/.test(result.confirmation)||
        !Array.isArray(result.files)||result.files.length>100||
        result.files.some(name=>typeof name!=='string'||!name.length||name.length>512))throw Error();
      if(!result.files.length){status.textContent='没有要回滚的文件。';return;}
      for(const name of result.files){
        const entry=document.createElement('li');entry.textContent=name;files.append(entry);
      }
      confirmed=result.confirmation;details.hidden=false;apply.hidden=false;
      status.textContent='核对文件后，再选择确认回滚。';
    }catch{if(live())status.textContent='暂时没有可用的回滚预览。可检查工作区，或在本机用 CLI 核对。';}
    finally{if(live())pending(false);}
  });
  apply.addEventListener('click',async()=>{
    if(!live()||busy||!confirmed||done||details.hidden)return;
    const confirmation=confirmed;
    // Consume the UI preview before the request, including on an uncertain network outcome.
    reset();pending(true);status.textContent='正在确认回滚结果…';
    try{
      const result=await request('apply',{confirmation});
      if(!live())return;
      if(result?.applied!==true)throw Error();
      done=true;status.textContent='已回滚本次任务的文件修改。';
    }catch{if(live())status.textContent='未确认回滚结果。请先检查本机工作区，再重新预览；不会自动重试。';}
    finally{if(live())pending(false);}
  });
}`;
