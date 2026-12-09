/** Shared with the browser controller at build time; no credential is persisted or put into a URL. */
export const webTaskFollowScript=String.raw`
let waiting;
function stopWaiting(message='已停止等待，任务仍按原状态运行。'){
  if(!waiting||operation!==waiting)return;
  waiting.abort();waiting=undefined;operation=undefined;
  status.textContent=message;controls();
}
by('stop-wait').addEventListener('click',()=>stopWaiting());
by('execution-stop').addEventListener('click',()=>{
  if(executionRun===operation)stopWaiting('已停止跟随；没有取消任务。');
});
function followControls(){
  by('stop-wait').disabled=!(waiting&&operation===waiting);
}
async function followTask(run,id,after){
  for(let attempt=0;attempt<2;attempt++){
    if(operation!==run||target.value.trim()!==id||selected?.id!==id)throw Error('stale');
    const response=await fetch(path(id)+'/events?cadence=live',{
      headers:{authorization:'Bearer '+token,'Last-Event-ID':String(after)},
      signal:run.signal,redirect:'error',cache:'no-store',credentials:'omit',
    }).catch(error=>{if(run.signal.aborted)throw error;return null;});
    if(!response)continue;
    if(!response.ok){const error=Error('stream');error.status=response.status;throw error;}
    if(!response.headers.get('content-type')?.startsWith('text/event-stream')||!response.body)
      throw Error('stream');
    const decoder=new TextDecoder('utf-8',{fatal:true}),reader=response.body.getReader();
    let buffer='',bytes=0;
    try{
      for(;;){
        const chunk=await reader.read().catch(error=>{if(run.signal.aborted)throw error;return null;});
        if(operation!==run||run.signal.aborted||target.value.trim()!==id||selected?.id!==id)throw Error('stale');
        if(!chunk||chunk.done)break;
        const {value}=chunk;
        bytes+=value.length;
        if(bytes>64*1024)throw Error('stream');
        buffer+=decoder.decode(value,{stream:true});
        let boundary;
        while((boundary=buffer.indexOf('\n\n'))!==-1){
          const lines=buffer.slice(0,boundary).split('\n');buffer=buffer.slice(boundary+2);
          if(lines.length===2&&lines[0]==='event: terminal'&&lines[1].startsWith('data: ')){
            const {state}=JSON.parse(lines[1].slice(6));
            if(!terminal.has(state)||selected.state!==state)throw Error('terminal');
            void readChildLog(true);
            return true;
          }
          if(lines.length!==3||lines[1]!=='event: task'||!lines[2].startsWith('data: '))
            throw Error('frame');
          const {seq,kind,state}=JSON.parse(lines[2].slice(6));
          if(!Number.isSafeInteger(seq)||seq<1||lines[0]!=='id: '+seq||!(kind==='approval'?decisions.has(state):['state','snapshot'].includes(kind)&&states.has(state)))
            throw Error('event');
          if(seq<=after)continue;
          if(seq!==after+1)throw Error('gap');
          selected.cursor=after=seq;
          if(kind==='approval')selected.approval=state;else selected.state=state;
          invalidateProvenance();
          recordTimeline(id,[{seq,kind,state}]);
          status.textContent=kind==='approval'?'审批状态：'+state:'任务状态：'+state;
        }
        void readChildLog(true);
        if(buffer.length>1024)throw Error('incomplete frame');
      }
    }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  }
  return false;
}
`;
