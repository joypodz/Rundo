import {pageDispatch,validDispatchText} from './page-dispatch.mjs';
import {App,applyDocumentTheme,applyHostStyleVariables} from '@modelcontextprotocol/ext-apps';
import {createElement,Activity,ArrowDown,ArrowUp,ArrowUpRight,LockKeyhole,ScanSearch,ListChecks,Waypoints,X,RefreshCw,
  CircleCheck,Clock3,CirclePause,Inbox,Link2,FileQuestion,CircleAlert,Square,SquarePen,History} from 'lucide';
const glyphs={Activity,ArrowDown,ArrowUp,ArrowUpRight,LockKeyhole,ScanSearch,ListChecks,Waypoints,X,RefreshCw,
  CircleCheck,Clock3,CirclePause,Inbox,Link2,FileQuestion,CircleAlert,Square,SquarePen,History};
const $=id=>document.getElementById(id);
const el=(tag,text,css)=>{
  const node=document.createElement(tag);
  if(text)node.textContent=text;
  if(css)node.className=css;
  return node;
};
const icon=name=>{
  const node=el('i');
  node.setAttribute('aria-hidden','true');
  node.append(createElement(glyphs[name]));
  return node;
};
for(const mark of document.querySelectorAll('[data-icon]'))mark.replaceWith(icon(mark.dataset.icon));
const root=document.documentElement;
const app=new App({name:'Rundo',version:RUNDO_PLUGIN_VERSION},{},{autoResize:false});
const key=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
const view=key();
let paired=false,working=false,epoch=0,items=[],selected=0,stamp='',timer,ready=false,refresh=true,starters=true;
let nativeChat=false,turns=[],chatTimer,autoTimer,autoPaused=false,pendingSince=0;
const draft=$('draft'),pair=$('pair'),drawer=$('drawer'),scroller=$('chat-scroll'),compose=$('composeBox');
let resumeCompose=false,manualMode=false,suspended=false,dispatchMode='inactive',pageDraft=false,hostMode;
const home=()=>root.dataset.surface==='home';
const dispatch=pageDispatch({
  modelContext:()=>document.modelContext,
  eligible:()=>home()&&ready&&paired&&nativeChat&&!manualMode&&!suspended&&hostMode==='fullscreen'&&document.visibilityState==='visible',
  onDraft(text){
    pageDraft=text!==undefined;
    $('pageProposal').hidden=!pageDraft;
    $('pageProposalText').textContent=text??'';
    $('confirmProposal').disabled=!pageDraft||working||turns.length>=20;
    if(pageDraft)$('pageProposal').scrollIntoView({block:'nearest'});
  },
  onMode(mode){dispatchMode=mode;draw();},
  updateContext:params=>app.updateModelContext(params,{timeout:1500}),
});
$('inputMode').onclick=()=>{
  manualMode=!manualMode;
  dispatch.sync();
  if(manualMode)showCompose();
  else if(compose.open)compose.close();
};
$('discardProposal').onclick=event=>{if(event.isTrusted)dispatch.discard();};
$('confirmProposal').onclick=event=>{
  if(!event.isTrusted||working||turns.length>=20)return;
  const text=dispatch.consume();
  if(text!==undefined)void submitChat(text);
};
function notice(text){
  $('notice').textContent=compose.open?'':text;
  $('draftNotice').textContent=compose.open?text:'';
  $('draftNotice').hidden=!compose.open||!text;
}
function showCompose(){
  if(pair.open||drawer.open||compose.open||$('write').hidden)return;
  compose.showModal();notice('');draft.focus();
}
$('write').onclick=showCompose;

const nearBottom=()=>scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<48;
const showLatest=()=>{$('latest').hidden=!turns.length||nearBottom()};
const scrollLatest=()=>{scroller.scrollTop=scroller.scrollHeight;showLatest()};
scroller.addEventListener('scroll',showLatest,{passive:true});
$('latest').onclick=scrollLatest;
const labels={
  task:['等待执行批准','FileQuestion'],read:['申请读取文件','FileQuestion'],followup:['等待核对补充','FileQuestion'],
  queued:['排队中','Clock3'],submitting:['正在连接 Agent','Activity'],running:['正在执行','Activity'],
  cancel_requested:['正在停止','Square'],succeeded:['执行已结束','CircleCheck'],failed:['执行失败','CircleAlert'],cancelled:['已取消','CirclePause']
};
const group=t=>t.attention?0:['succeeded','failed','cancelled'].includes(t.state)?2:1;
const rowTarget=new WeakMap();
let drawnFeed;
function renderFeed(){
  const groups=[[],[],[]];
  for(const item of items)groups[group(item)].push(item);
  $('total').hidden=!groups[0].length;
  $('total').textContent=String(groups[0].length);
  for(const button of document.querySelectorAll('[data-group]')){
    const n=Number(button.dataset.group);
    button.setAttribute('aria-pressed',String(n===selected));
    button.querySelector('span').textContent=groups[n].length||'';
  }
  const list=groups[selected];
  const feed=$('feed');
  const signature=JSON.stringify([paired,selected,list]);
  const changed=signature!==drawnFeed;
  drawnFeed=signature;
  if(changed&&!list.length){
    const empty=el('div','','empty');
    empty.append(icon(!paired?'Link2':['Inbox','Activity','History'][selected]),el('p',!paired?'连接本机 Rundo 后，可在这里查看任务进展。':['暂时没有需要你处理的事项。','当前没有正在执行的任务。','还没有已结束的任务。'][selected]));
    feed.replaceChildren(empty);
  }else if(changed){
    const scroll=feed.scrollTop;
    const focused=rowTarget.get(document.activeElement);
    let replacement;
    feed.replaceChildren(...list.map(t=>{
      const row=el(t.target?'button':'div','','row');
      const [label,glyph]=labels[t.stopping?'cancel_requested':t.attention||t.state];
      const title=el('span',label);
      title.append(el('span','任务 · '+t.ref));
      row.append(icon(glyph),title);
      if(t.target){
        rowTarget.set(row,t.target);
        if(focused===t.target)replacement=row;
        row.title='在 Web IM 中查看';
        row.setAttribute('aria-label',label+'，任务 '+t.ref+'，在 Web IM 中查看');
        row.append(icon('ArrowUpRight'));
        row.onclick=()=>void openWeb(undefined,t.target);
      }
      return row;
    }));
    if(focused)(replacement||document.querySelector('#tabs [aria-pressed=true]')).focus({preventScroll:true});
    feed.scrollTop=scroll;
  }
  $('refresh').hidden=!paired;
  $('refresh').disabled=working;
  $('detail').textContent=paired?'打开 Web IM 首页':'连接本机';
  $('feedStatus').textContent=paired?'更新于 '+stamp+' · 当前工作区最多 40 项':'默认不读取本机任务';
}
function draw(){
  root.dataset.online=String(paired);
  if(root.dataset.native!==String(nativeChat)){
    root.dataset.native=String(nativeChat);
    $('send').lastElementChild.replaceWith(icon(nativeChat?'ArrowUp':'ArrowUpRight'));
  }
  $('state').textContent=paired?'已连接':'未连接';
  $('pairTitle').textContent=paired?'已连接本机 Rundo':'连接本机 Rundo';
  $('online').hidden=!paired;$('offline').hidden=paired;
  $('attach').disabled=working;
  $('open').disabled=working;
  $('hint').textContent=nativeChat?'先发起任务，再单独批准':paired?'浏览器内发送':'仅此页可见';
  $('action').textContent=nativeChat?'发送':draft.value.trim()?'去 Rundo 核对':paired?'打开 Web IM':'连接本机';
  $('send').title=nativeChat?'在此页发起待批准任务':'在浏览器中核对，需手动发送';
  $('conversation').hidden=!turns.length;
  $('welcome').hidden=Boolean(turns.length);
  const nativeInput=home()&&!manualMode;
  $('write').hidden=nativeInput;
  $('starters').hidden=nativeInput||!starters||Boolean(draft.value);
  $('inputMode').hidden=!home();
  $('inputMode').textContent=manualMode?'返回 Codex 原生输入':'切换手动输入';
  $('nativeGuide').hidden=!nativeInput;
  $('nativeGuide').textContent=!paired?'连接本机 Rundo 后，可检查原生输入委派。':dispatchMode==='native'?
    '在 Codex 原生输入框说「交给 Rundo …」。草稿出现在本页，确认交办后再批准执行。':
    dispatchMode==='pending'?'正在检查当前页面的原生委派能力。':
      '此页面未能启用原生委派；可以主动切换手动输入。';
  $('confirmProposal').disabled=!pageDraft||working||turns.length>=20;
  for(const turn of turns)turn.approve.disabled=working;
  showLatest();
  renderFeed();
}
function schedule(){
  clearTimeout(timer);
  if(paired&&refresh&&!document.hidden)timer=setTimeout(()=>sync(false),10000);
}
function showFeed(){
  if(!pair.open&&!drawer.open&&!compose.open){renderFeed();drawer.showModal();}
}
function showPair(fromCompose=false){
  if(!pair.open&&!drawer.open){
    if(compose.open){
      if(!fromCompose)return;
      resumeCompose=true;compose.close();
    }
    $('pairError').textContent='';
    pair.showModal();
    if(!paired)$('tryAuto').focus();
  }
}
function clear(){
  epoch++;items=[];paired=false;working=false;stamp='';dispatch.retire();dispatchMode='inactive';
  clearTimeout(timer);clearTimeout(chatTimer);nativeChat=false;turns=[];$('conversation').replaceChildren();draw();
}
let callTail=Promise.resolve(),lastChatCall=-Infinity;
function call(name,args={}){
  const at=epoch;
  const result=callTail.then(async()=>{
    if(!ready||at!==epoch)return {ok:false};
    if(name.startsWith('chat_')){
      const delay=135-(performance.now()-lastChatCall);
      if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay));
      if(at!==epoch||!paired||suspended||document.hidden)return {ok:false};
      lastChatCall=performance.now();
    }
    try{
      const r=await app.callServerTool({name:'rundo.'+name,arguments:{view,...args}},{timeout:5500});
      return r.structuredContent||{ok:false};
    }catch{return {ok:false};}
  });
  callTail=result.catch(()=>{});
  return result;
}
async function disconnect(){
  const live=paired||working;clear();
  if(live)await call('disconnect');
}
function update(rows){
  items=rows;paired=true;
  stamp=new Date().toLocaleTimeString('zh-CN',{hour12:false});
}
async function sync(manual){
  if(!paired||working)return;
  const at=epoch;working=true;$('refresh').disabled=true;
  const result=await call('status');
  if(at!==epoch)return;
  if(result.ok)update(result.items);
  else if(!result.busy){clear();notice('连接已结束，正在寻找本机 Rundo。');queueAuto(500);return;}
  working=false;draw();schedule();
  if(manual&&result.busy)$('feedStatus').textContent='刷新太快，请稍后重试。';
}
async function openWeb(text,target){
  const message=value=>{if(target&&drawer.open)$('feedStatus').textContent=value;else notice(value)};
  if(!paired){showPair(compose.open);return;}
  if(working){message('正在核对连接，请稍后再试。');return;}
  if(text&&(new TextEncoder().encode(text).length>12000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))){
    notice('请去掉控制字符，草稿最多 12,000 字节。');return;
  }
  const at=epoch;working=true;$('send').disabled=true;
  const result=await call('open',target?{target}:text?{draft:text}:{});
  $('send').disabled=false;
  if(at!==epoch)return;
  working=false;
  if(result.ok){
    if(text&&compose.open)compose.close();
    message(target?'已请求打开此任务。请在 Web IM 中核对。':text?'已请求打开浏览器。请核对草稿后手动发送。':'已请求在浏览器中打开 Web IM。');
  }
  else if(result.expired)message('这条活动已变更，请刷新后重新选择。');
  else if(result.busy)message('请求较频繁，请稍后重试。');
  else{clear();message('未能确认是否打开。请先查看浏览器，再重新配对。');}
  schedule();
}
function connected(result){
  update(result.items);nativeChat=result.chat===true;
  selected=items.some(t=>group(t)===0)?0:items.some(t=>group(t)===1)?1:items.length?2:0;
  pendingSince=0;clearTimeout(autoTimer);$('autoStatus').hidden=true;
  draw();schedule();
  if(pair.open)pair.close();
  const resume=resumeCompose;resumeCompose=false;
  if(resume){manualMode=true;draw();showCompose();}
  dispatch.sync();
  if(nativeChat)notice('已连接。消息先提交为待批准任务。');
  else if(!resume)showFeed();
}
function queueAuto(ms=5000){
  clearTimeout(autoTimer);
  if(ready&&!autoPaused&&!paired&&!document.hidden)autoTimer=setTimeout(()=>void connectAuto(),ms);
}
async function connectAuto(manual=false){
  if(manual){autoPaused=false;pendingSince=0;$('manualPair').open=false;}
  if(!ready||paired||autoPaused||$('manualPair').open)return;
  if(working){queueAuto(400);return;}
  const at=epoch;working=true;
  const result=await call('auto');
  if(at!==epoch)return;
  working=false;
  if(result.ok){connected(result);return;}
  const status=$('autoStatus');
  if(result.state==='pending'){
    if(!pendingSince)pendingSince=Date.now();
    const expired=Date.now()-pendingSince>=58_000;
    status.textContent=expired?'本次信任请求已过期，点击上方按钮重试。':
      '指纹 '+result.fingerprint+'。与 Rundo 终端显示一致时，按 t 信任。';
    status.hidden=false;
    if(!pair.open&&!drawer.open&&!compose.open)showPair();
    if(!expired)queueAuto(1800);
    else autoPaused=true;
  }else if(result.state==='blocked'||result.state==='multiple'){
    status.textContent=result.state==='multiple'?'检测到多个 Rundo 实例。暂不自动选择，可改用当前终端的配对码。':
      '当前工作区已有其他插件信任。确认要换设备时，先在 Rundo 终端按 x 撤销旧信任。';
    status.hidden=false;
    if(manual)showPair();
  }else{
    status.hidden=!manual;
    status.textContent=result.state==='busy'?'本机连接正在处理，稍后重试。':'还没发现可连接的 Rundo。请先启动本机服务。';
    queueAuto(6500);
  }
  draw();
}
$('tryAuto').onclick=()=>void connectAuto(true);
$('manualPair').ontoggle=()=>{if($('manualPair').open)clearTimeout(autoTimer);};
$('pairForm').onsubmit=async e=>{
  e.preventDefault();
  if(working)return;
  clearTimeout(autoTimer);
  const code=$('code').value.replace(/[\s-]/g,'');
  $('code').value='';
  if(!/^[1-9]\d{3}[1-9]\d{7}$/.test(code)){$('pairError').textContent='请输入终端显示的 12 位配对码。';return;}
  const at=epoch;
  working=true;$('pairError').textContent='正在连接…';draw();
  const result=await call('pair',{code});
  if(at!==epoch)return;
  working=false;
  if(!result.ok){
    $('pairError').textContent=ready?'配对失败。请核对终端配对码，或按 d 关闭旧连接后再试。':'桌面宿主尚未就绪，请重新打开 Rundo。';
    draw();$('code').focus();return;
  }
  connected(result);
};
$('activity').onclick=showFeed;
$('connect').onclick=()=>showPair();
$('refresh').onclick=()=>sync(true);
$('detail').onclick=()=>{drawer.close();if(paired)openWeb();else showPair()};
$('leave').onclick=()=>{autoPaused=true;clearTimeout(autoTimer);pair.close();void disconnect();notice('已断开，草稿保留在此页面。')};
$('open').onclick=()=>{pair.close();void openWeb()};
pair.onclose=()=>{$('code').value='';if(!paired){resumeCompose=false;autoPaused=true;clearTimeout(autoTimer);if(working)void disconnect();}};
for(const b of document.querySelectorAll('[data-close]'))b.onclick=()=>b.closest('dialog').close();
for(const box of [drawer,pair,compose])box.addEventListener('click',e=>{
  if(e.target!==box)return;
  const r=box.getBoundingClientRect();
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)box.close();
});
for(const b of document.querySelectorAll('[data-group]'))b.onclick=()=>{
  selected=Number(b.dataset.group);$('feed').scrollTop=0;renderFeed();
};
for(const b of document.querySelectorAll('[data-start]'))b.onclick=()=>{
  if(!draft.value)draft.value=b.dataset.start;
  draw();showCompose();
};
draft.oninput=()=>{notice('');draw()};
let composing=false;
draft.oncompositionstart=()=>{composing=true};
draft.oncompositionend=()=>{composing=false};
draft.onkeydown=e=>{
  if(e.key==='Enter'&&!e.isComposing&&!composing&&e.keyCode!==229&&!e.shiftKey&&
    (nativeChat||e.ctrlKey||e.metaKey)){
    e.preventDefault();$('composer').requestSubmit();
  }
};
function queueChat(ms=800){
  clearTimeout(chatTimer);
  if(nativeChat&&!suspended&&!document.hidden&&turns.some(t=>!t.done))chatTimer=setTimeout(readChat,ms);
}
function addTurn(text){
  const node=el('article','','turn'),question=el('p',text,'user-message');
  const output=el('div','','agent-message'),status=el('p','正在核对提交…','fine'),executor=el('p','','executor');
  executor.hidden=true;
  status.setAttribute('role','status');
  const approve=el('button','批准执行','approve');approve.type='button';approve.hidden=true;
  node.append(question,executor,output,status,approve);$('conversation').append(node);
  const turn={ref:key(),text,after:0,offset:0,output,status,executor,approve,done:false,submissionUnknown:true};
  approve.onclick=async event=>{
    if(!event.isTrusted)return;
    if(working||!turn.review){notice('正在核对任务，请稍后再批准。');return;}
    const at=epoch,review=turn.review;
    working=true;turn.review=undefined;approve.hidden=true;draw();
    const result=await call('chat_approve',{ref:turn.ref,review});
    if(at!==epoch)return;
    working=false;
    status.textContent=result.ok?'批准已记录，等待执行。':'审批结果待核对，不会自动重试。';
    if(!result.ok)turn.decisionUnknown=true;
    draw();queueChat(150);
  };
  turns.push(turn);draw();scrollLatest();
  return turn;
}
async function submitChat(proposal){
  const original=draft.value,text=validDispatchText(proposal??original);
  if(working||!paired||suspended||document.hidden)return;
  if(!text){notice('每条消息最多 6,000 字节，不允许控制字符。');return;}
  if(turns.some(t=>t.text===text&&t.submissionUnknown)){notice('同一条消息的提交尚未确认，请先核对原任务。');return;}
  if(turns.length>=20){notice('本次配对已达到 20 条上限，请先核对现有任务。');return;}
  const at=epoch,turn=addTurn(text);
  working=true;draw();
  const result=await call('chat_submit',{ref:turn.ref,text});
  if(at!==epoch)return;
  working=false;
  // Do not announce "received" here: verify the original reference via chat_read.
  if(proposal===undefined&&result.ok&&draft.value===original){
    draft.value='';
    if(compose.open)compose.close();
  }
  if(!result.ok){turn.uncertaintyShown=true;notice('提交结果待核对。请勿重复发送。');}
  draw();queueChat(150);
}
let pollIndex=0;
async function readChat(){
  const live=turns.filter(t=>!t.done);
  if(!nativeChat||suspended||document.hidden||!live.length)return;
  if(working){queueChat();return;}
  const turn=live[pollIndex++%live.length],at=epoch;
  working=true;draw();
  const result=await call('chat_read',{ref:turn.ref,after:turn.after,offset:turn.offset});
  if(at!==epoch)return;
  working=false;
  // On old terminals chat_read only returns ok+state after it has looked up
  // the owned task; chat_submit's old naked ok is never used as proof.
  const confirmed=result.ok&&Object.hasOwn(labels,result.state)&&typeof result.pending==='boolean'&&
    (result.receipt==='recorded'||result.receipt===undefined);
  if(confirmed){
    const follow=nearBottom();
    turn.executor.textContent='执行端：'+(result.executor||'本机默认 Agent');turn.executor.hidden=false;
    turn.misses=0;
    if(turn.submissionUnknown){turn.submissionUnknown=false;if(turn.uncertaintyShown)notice('已核实原任务，未重复发送。');}
    if(result.chunk&&result.chunk.seq>turn.after){
      turn.offset=result.chunk.offset;
      if(!turn.offset)turn.after=result.chunk.seq;
      turn.output.append(document.createTextNode(result.chunk.text));
    }
    const expired=Number.isFinite(result.expiresAt)&&result.expiresAt<=Date.now();
    turn.review=result.review&&!expired&&!turn.decisionUnknown?result.review:undefined;
    turn.approve.hidden=!turn.review;
    if(!result.pending)turn.decisionUnknown=false;
    const status=expired?'审批已过期，未从此页启动。':result.pending?
      turn.decisionUnknown?'审批结果待核对，请在 Web IM 查看原任务。':turn.review?'已接单，等待批准以上消息。':'已接单；本次审批请到 Web IM 核对。':
      (result.attention?'有额外操作待核对，请在 Web IM 查看。':labels[result.state]?.[0]||'正在核对状态。')+
      (result.incomplete?' 部分输出可能不完整。':'');
    if(turn.status.textContent!==status)turn.status.textContent=status;
    if(follow)scrollLatest();else showLatest();
    turn.done=expired||(!result.chunk&&['succeeded','failed','cancelled'].includes(result.state));
  }else if(!result.busy){
    turn.misses=(turn.misses||0)+1;
    turn.review=undefined;turn.approve.hidden=true;
    turn.status.textContent='尚未核实，请勿重复发送。若连接已断开，请在 Web IM 查找原任务。';
    if(turn.misses>=5){
      turn.done=true;
      if(!turn.lookup){
        const lookup=el('button','重新核对原任务','approve');lookup.type='button';
        lookup.onclick=()=>{turn.done=false;turn.misses=0;lookup.remove();turn.lookup=undefined;queueChat(150);};
        turn.lookup=lookup;turn.status.after(lookup);
      }
    }
  }
  draw();queueChat(result.chunk?180:800);
}
$('composer').onsubmit=e=>{
  e.preventDefault();
  if(nativeChat)void submitChat();
  else void openWeb(draft.value.trim()?draft.value:undefined);
};
document.addEventListener('visibilitychange',()=>{dispatch.sync();schedule();queueChat();queueAuto();});
document.addEventListener('freeze',()=>{suspended=true;dispatch.retire();});
document.addEventListener('resume',()=>{suspended=false;dispatch.sync();queueChat();});
window.addEventListener('pageshow',()=>{suspended=false;dispatch.sync();});
window.addEventListener('pagehide',()=>{suspended=true;dispatch.retire();});
let occludingRects;
// The host composer is outside this iframe. Reserve the documented occlusion area
// instead of touching host DOM, and keep a small inset on older fullscreen hosts.
function resizeForHost(){
  const w=root.clientWidth,h=root.clientHeight;
  let inset=occludingRects===undefined&&root.dataset.surface==='home'?76:0;
  for(const rect of occludingRects??[]){
    if(!rect||![rect.x,rect.y,rect.width,rect.height].every(Number.isFinite)||
      rect.width<=0||rect.height<=0||rect.x>=w||rect.x+rect.width<=0||rect.y>=h||rect.y+rect.height<h*.55)continue;
    inset=Math.max(inset,h-Math.max(rect.y,h*.40)+10);
  }
  root.style.setProperty('--host-dock',Math.min(inset,Math.max(0,h*.58))+'px');
  showLatest();
}
window.addEventListener('resize',resizeForHost);
function theme(ctx={}){
  if(Array.isArray(ctx['openai/occludingRects']))occludingRects=ctx['openai/occludingRects'].slice(0,24);
  if(typeof ctx.displayMode==='string'){hostMode=ctx.displayMode;dispatch.sync();}
  resizeForHost();
  if(ctx.styles?.variables)applyHostStyleVariables(ctx.styles.variables);
  applyDocumentTheme(ctx.theme||app.getHostContext()?.theme||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'));
  for(const [side,px] of Object.entries(ctx.safeAreaInsets||{}))if(Number.isFinite(px))root.style.setProperty('--safe-'+side,px+'px');
  if(ctx['openai/deepLink']?.url==='/activity')showFeed();
}
app.onhostcontextchanged=theme;
app.ontoolresult=({structuredContent:data})=>{
  if(data?.preferences){refresh=data.preferences.refresh;starters=data.preferences.starters;draw();schedule()}
  if(data?.surface==='activity')showFeed();
};
app.onteardown=async()=>{suspended=true;dispatch.retire();await disconnect();return {}};
window.addEventListener('pagehide',()=>void disconnect());
theme();draw();
if(root.dataset.surface==='activity')showFeed();
app.connect().then(()=>{ready=true;theme(app.getHostContext());dispatch.sync();queueAuto(450)})
  .catch(()=>notice('桌面未完成连接，请从插件页面重新打开 Rundo。'));
