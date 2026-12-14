const encoder=new TextEncoder();
export function validDispatchText(value){
  if(typeof value!=='string'||!value.isWellFormed())return;
  const text=value.trim();
  if(text&&encoder.encode(text).length<=6000&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))return text;
}
const description='仅当用户明确说把任务交给 Rundo，才在当前页面放入待核对草稿。它不创建任务、不批准或运行 Worker。不要把普通聊天发送到这里，也不要自行补充文件、命令或扩大范围。';
const context=[{type:'text',text:'当前是已配对的 Rundo 首页。用户明确要求交给 Rundo 时，可以用此页的 rundo_dispatch 提议任务；它只保存待核对草稿，必须在 Rundo 页面由用户确认。不要把草稿称作已接单或已执行。普通问答不派单。'}];

// WebMCP supplies no trusted native Codex thread identity here. The lifecycle
// guard is defense in depth; even a live invocation has no ledger write path.
export function pageDispatch({modelContext,eligible,onDraft,onMode,updateContext}){
  let active,failed=false,draft,serial=Promise.resolve(),advertised=false;
  function advertise(visible){
    if(advertised===visible)return;
    advertised=visible;
    serial=serial.then(()=>updateContext({content:visible?context:[]})).catch(()=>{});
  }
  function retire(){
    const lease=active;active=undefined;
    if(lease){
      lease.controller.abort();
      // Some preview hosts expose the earlier unregister method; abort remains
      // authoritative in current hosts. The captured callback always fails closed.
      try{Promise.resolve(lease.model.unregisterTool?.('rundo_dispatch')).catch(()=>{});}catch{}
    }
    if(draft!==undefined){draft=undefined;onDraft(undefined);}
    advertise(false);
  }
  function sync(){
    const model=modelContext();
    if(failed||typeof model?.registerTool!=='function'||!eligible()){
      retire();onMode(failed||typeof model?.registerTool!=='function'?'unsupported':'inactive');return;
    }
    if(active)return;
    const lease={model,controller:new AbortController(),ready:false};
    active=lease;
    onMode('pending');
    const tool={
      name:'rundo_dispatch',description,
      inputSchema:{type:'object',properties:{text:{type:'string',maxLength:6000}},required:['text'],additionalProperties:false},
      execute:async (args,options)=>{
        if(active!==lease||lease.controller.signal.aborted||options?.signal?.aborted||!lease.ready||!eligible())
          return {state:'unavailable',message:'此 Rundo 页面未激活或未配对，没有创建任务。'};
        const text=args&&typeof args==='object'&&!Array.isArray(args)&&
          Object.keys(args).length===1&&Object.hasOwn(args,'text')?validDispatchText(args.text):undefined;
        if(!text)return {state:'invalid',message:'仅接受一条有效的任务文本，最多 6,000 字节；没有创建任务。'};
        if(draft!==undefined&&draft!==text)return {state:'draft_exists',message:'页面已有待核对草稿；没有覆盖，也没有创建任务。'};
        if(draft===undefined){draft=text;onDraft(text);}
        return {state:'draft_pending_confirmation',message:'已放入当前 Rundo 页的待核对草稿，未接单。请用户查看任务正文并确认交办。'};
      },
    };
    let registration;
    try{registration=model.registerTool(tool,{signal:lease.controller.signal});}
    catch(error){registration=Promise.reject(error);}
    void Promise.resolve(registration).then(()=>{
      if(active!==lease||!eligible()){
        if(active===lease)retire();
        return;
      }
      lease.ready=true;advertise(true);onMode('native');
    },()=>{
      if(active!==lease)return;
      failed=true;retire();onMode('unsupported');
    });
  }
  function consume(){
    if(!active?.ready||!eligible()||draft===undefined)return;
    const text=draft;draft=undefined;onDraft(undefined);return text;
  }
  return {sync,retire,consume,discard(){draft=undefined;onDraft(undefined);}};
}
