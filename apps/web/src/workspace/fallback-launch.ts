/** Standalone owner Workspace control. Reads may recover an uncertain receipt, but no
 * refresh, task switch, or ordinary approval can submit a fallback grant. */
export const mountFallbackLaunchJs=String.raw`function mountFallbackLaunch(host,taskId,current,request,live,open){
  const action='approve-primary-and-authorize-one-fallback-v1',revokeAction='revoke-one-fallback-v1';
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,hash=/^[a-f0-9]{64}$/,name=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
  const keys=(o,allowed)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>allowed.includes(k));
  const valid=(re,v)=>typeof v==='string'&&re.test(v);
  let active=true,mode='hidden',busy=false,stamp,receipt,lastRead=0,timer,ambiguous='',awaitingDetail=false;
  const here=()=>active&&live();
  function add(tag,text,parent=host){const el=document.createElement(tag);el.textContent=text;parent.append(el);return el;}
  function btn(label,fn,parent){const b=add('button',label,parent);b.type='button';b.onclick=fn;return b;}
  host.replaceChildren();host.hidden=true;
  add('h3','限流时的备用 Agent');
  const status=add('p','');status.setAttribute('role','status');
  const compose=add('div','');
  const edit=btn('另选：授权一次备用接班',()=>{if(here()&&!busy&&mode==='available'&&current())display('edit','填写只在本次 429 接班时发送的完整指令。');},compose);
  const label=add('label','备用 Agent 的完整指令',compose),input=add('textarea','',label);
  input.maxLength=3000;input.rows=3;input.autocomplete='off';
  const preview=btn('预览备用接班授权',()=>inspect(),compose);
  const review=add('div','');add('h4','核对这次执行权限',review);
  const summary=add('p','',review),disclosure=add('p','',review),payload=add('pre','',review);
  payload.tabIndex=0;payload.setAttribute('aria-label','只发送给备用 Agent 的完整指令');
  const confirm=btn('批准原任务，并允许备用 Agent 自动执行一次',()=>write('confirm'),review);
  const back=btn('放弃此预览',()=>{if(here()&&!busy&&mode==='review')display('edit','预览已作废。没有批准原任务或备用接班。');},review);
  const refresh=btn('核对授权状态',()=>{if(here()&&!busy)void read();});
  const revoke=btn('撤销尚未启动的备用授权',()=>write('revoke'));
  const successor=btn('查看备用任务',()=>{if(here()&&!busy&&receipt?.successorId)open(receipt.successorId);});
  function display(m,note){
    mode=m;host.hidden=m==='hidden';status.textContent=note;
    compose.hidden=!['available','edit','review'].includes(m);edit.hidden=m!=='available';
    label.hidden=preview.hidden=m!=='edit';review.hidden=m!=='review';
    refresh.hidden=!['receipt','uncertain'].includes(m);
    revoke.hidden=m!=='receipt'||!['armed','assigned'].includes(receipt?.state);
    successor.hidden=m!=='receipt'||!receipt?.successorId;
    for(const b of [edit,preview,confirm,back,refresh,revoke,successor,input])b.disabled=busy;
    if(m!=='review'){clearTimeout(timer);stamp=undefined;summary.textContent=disclosure.textContent=payload.textContent='';}
    if(!['review','edit'].includes(m))input.value='';
  }
  function got(r,expected=''){
    if(!keys(r,['digest','state','successorId'])||!valid(hash,r.digest)||(expected&&r.digest!==expected)||
      !['armed','assigned','spent','revoked'].includes(r.state)||
      (r.successorId!==undefined&&!valid(uuid,r.successorId)))return false;
    receipt=r;ambiguous='';const text={
      armed:'备用授权已记录。只有核实原任务限流并退出后才能使用；未代表备用 Agent 已启动。',
      assigned:'授权已绑定一个备用任务，尚未消耗启动权限。',
      spent:'一次启动权限已消耗。请查看备用任务；这不代表任务成功。',
      revoked:'备用授权已撤销。这不取消已批准的原任务。'};
    display('receipt',text[r.state]);return true;
  }
  async function read(){
    if(!here()||busy)return;busy=true;lastRead=Date.now();
    try{const r=await request('');if(!here())return;busy=false;
      const expected=ambiguous||receipt?.digest;
      if(got(r,expected))return;
      awaitingDetail=!expected&&keys(r,['state'])&&r.state==='available'&&!current();
      if(!expected&&keys(r,['state'])&&r.state==='available'&&current()){
        receipt=undefined;display('available','通常只需批准原任务。备用指令备案不授予启动权限；只有下方另行授权才允许自动接班。');
      }else if(expected)display('uncertain','未核实这份授权，不会重发请求。可稍后手动核对。');
      else display('hidden','');
    }catch(e){if(!here())return;busy=false;
      if(ambiguous||receipt)display('uncertain','未能核实备用授权，请稍后核对。不会自动提交。');else display('hidden','');
    }
  }
  function validReview(x,ctx,instruction){
    const r=x?.recipe,now=Date.now();
    return keys(x,['action','digest','disclosure','recipe','reviewExpiresAt'])&&x.action===action&&valid(hash,x.digest)&&
      typeof x.disclosure==='string'&&x.disclosure.trim()&&x.disclosure.length<=600&&
      keys(r,['v','tenant','owner','workspace','threadId','sourceTaskId','sourceApprovalId','sourceActionDigest',
        'sourceAgentId','sourceRevision','targetAgentId','targetRevision','sourceModel','targetModel','access',
        'trigger','maxAttempts','context','instruction','expiresAt'])&&r.v===1&&r.threadId==='direct'&&valid(name,r.workspace)&&
      typeof r.tenant==='string'&&typeof r.owner==='string'&&r.sourceTaskId===taskId&&r.sourceApprovalId===ctx.id&&
      r.sourceActionDigest===ctx.digest&&valid(name,r.sourceAgentId)&&valid(name,r.targetAgentId)&&r.targetAgentId!==r.sourceAgentId&&
      valid(hash,r.sourceRevision)&&valid(hash,r.targetRevision)&&r.sourceRevision!==r.targetRevision&&r.instruction===instruction&&
      r.targetModel==='agent-default'&&r.sourceModel==='agent-default'&&r.access==='unrestricted'&&r.context==='none'&&
      r.maxAttempts===1&&r.trigger==='sealed-429'&&Number.isSafeInteger(x.reviewExpiresAt)&&now<x.reviewExpiresAt&&
      Number.isSafeInteger(r.expiresAt)&&x.reviewExpiresAt<=r.expiresAt&&Number.isFinite(new Date(r.expiresAt).getTime());
  }
  function same(ctx){const c=current();return !!c&&!!ctx&&c.id===ctx.id&&c.digest===ctx.digest;}
  async function inspect(){
    if(!here()||busy||mode!=='edit')return;
    const ctx=current(),instruction=input.value;
    if(!ctx||!instruction||instruction!==instruction.trim()||new TextEncoder().encode(instruction).length>3000){
      display('edit','请填写完整指令，去除首尾空白，最多 3000 个 UTF-8 字节。');return;
    }
    busy=true;display('edit','正在读取预览，不会启动 Agent。');
    try{const x=await request('/preview',{approvalId:ctx.id,actionDigest:ctx.digest,instruction});
      if(!here())return;busy=false;
      if(!same(ctx)||!validReview(x,ctx,instruction))throw Error();
      const r=x.recipe;stamp={digest:x.digest,deadline:x.reviewExpiresAt,ctx};display('review','先核对上方原任务正文，再核对以下完整备用指令。');
      summary.textContent='工作区：'+r.workspace+'；原 Agent：'+r.sourceAgentId+' → 备用 Agent：'+r.targetAgentId+
        '。两端均使用 Agent 默认模型，以本机用户权限运行，不是只读沙盒。仅在已确认的 429 和原进程退出后允许一次启动。'+
        '不附带原任务输出、产物或规则。授权到期：'+new Date(r.expiresAt).toLocaleString()+'。';
      disclosure.textContent=x.disclosure;payload.textContent=instruction;
      timer=setTimeout(()=>{if(here()&&mode==='review')display('edit','预览已过期；请重新核对。');},Math.min(120001,Math.max(0,x.reviewExpiresAt-Date.now())));
    }catch{if(here()){busy=false;display(same(ctx)?'edit':'hidden','无法核实当前任务的备用授权预览。请更新任务后再试。');}}
  }
  async function write(op){
    if(!here()||busy)return;
    const s=stamp,isConfirm=op==='confirm';
    if(isConfirm){
      if(mode!=='review'||!s)return;
      if(!same(s.ctx)||Date.now()>=s.deadline){display('edit','审批已变更或预览已过期；请重新核对。');return;}
    }else if(mode!=='receipt'||!receipt||!['armed','assigned'].includes(receipt.state))return;
    ambiguous=isConfirm?s.digest:receipt.digest;
    const expected=ambiguous;busy=true;display('uncertain','正在提交本次决定…');
    try{const r=await request('/'+op,{action:isConfirm?action:revokeAction,digest:expected});
      if(!here())return;busy=false;if(got(r,expected))return;
    }catch{if(!here())return;busy=false;}
    // Never repeat an unacknowledged write. Recover only via an owner-authenticated read.
    await read();
  }
  void read();
  return {
    sync(){if(!here()||busy)return;
      // A freshly submitted task's receipt precedes the owner's full prompt review.
      if(mode==='hidden'&&awaitingDetail&&current()){awaitingDetail=false;void read();return;}
      if((mode==='available'||mode==='edit'||mode==='review')&&(!current()||stamp&&!same(stamp.ctx))){
        display('hidden','');void read();
      }else if(mode==='receipt'&&['armed','assigned'].includes(receipt?.state)&&Date.now()-lastRead>=5000)void read();
    },
    close(){active=false;clearTimeout(timer);stamp=receipt=undefined;ambiguous='';input.value='';host.hidden=true;host.replaceChildren();}
  };
}`;
