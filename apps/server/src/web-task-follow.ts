/** Shared with the browser controller at build time; no credential is persisted or put into a URL. */
export const webTaskFollowScript=String.raw`
let waiting;
function stopWaiting(message='已停止等待，任务仍按原状态运行。'){
  if(!waiting||operation!==waiting)return;
  waiting.abort();waiting=undefined;operation=undefined;
  status.textContent=message;controls();
}
by('stop-wait').addEventListener('click',()=>stopWaiting());
function followControls(){
  by('stop-wait').disabled=!(waiting&&operation===waiting);
}
async function followTask(run,id,after){
  for(let attempt=0;attempt<2;attempt++){
    if(operation!==run||target.value.trim()!==id||selected?.id!==id)throw Error('stale');
    const response=await fetch(path(id)+'/events?cadence=live',{
      headers:{authorization:'Bearer '+token,'Last-Event-ID':String(after)},
      signal:run.signal,redirect:'error',cache:'no-store',credentials:'omit',
    });
    if(!response.ok||!response.headers.get('content-type')?.startsWith('text/event-stream')||!response.body)
      throw Error('stream');
    const decoder=new TextDecoder('utf-8',{fatal:true}),reader=response.body.getReader();
    let buffer='',bytes=0;
    try{
      for(;;){
        const {value,done}=await reader.read();
        if(operation!==run||run.signal.aborted||target.value.trim()!==id||selected?.id!==id)throw Error('stale');
        if(done)break;
        bytes+=value.length;
        if(bytes>64*1024)throw Error('stream');
        buffer+=decoder.decode(value,{stream:true});
        let boundary;
        while((boundary=buffer.indexOf('\n\n'))!==-1){
          const lines=buffer.slice(0,boundary).split('\n');buffer=buffer.slice(boundary+2);
          if(lines.length===2&&lines[0]==='event: terminal'&&lines[1].startsWith('data: ')){
            const {state}=JSON.parse(lines[1].slice(6));
            if(!terminal.has(state)||selected.state!==state)throw Error('terminal');
            return true;
          }
          if(lines.length!==3||lines[0]!=='id: '+(after+1)||lines[1]!=='event: task'||!lines[2].startsWith('data: '))
            throw Error('frame');
          const {seq,kind,state}=JSON.parse(lines[2].slice(6));
          if(seq!==after+1||!(kind==='approval'?decisions.has(state):['state','snapshot'].includes(kind)&&states.has(state)))
            throw Error('event');
          after=seq;
          recordTimeline(id,[{seq,kind,state}]);
          if(kind==='approval')selected.approval=state;else selected.state=state;
          status.textContent=kind==='approval'?'审批状态：'+state:'任务状态：'+state;
        }
        if(buffer.length>1024)throw Error('incomplete frame');
      }
    }finally{await reader.cancel().catch(()=>{});}
  }
  return false;
}
`;
