import {App,applyDocumentTheme,applyHostStyleVariables} from '@modelcontextprotocol/ext-apps';
import {createElement,Activity,ArrowUpRight,LockKeyhole,ScanSearch,ListChecks,Waypoints,X,RefreshCw,
  CircleCheck,Clock3,CirclePause,Inbox,Link2,FileQuestion,CircleAlert,Square,History} from 'lucide';
const glyphs={Activity,ArrowUpRight,LockKeyhole,ScanSearch,ListChecks,Waypoints,X,RefreshCw,
  CircleCheck,Clock3,CirclePause,Inbox,Link2,FileQuestion,CircleAlert,Square,History};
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
const view=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('');
let paired=false,working=false,epoch=0,items=[],selected=0,stamp='',timer,ready=false,refresh=true,starters=true;
const notice=text=>{$('notice').textContent=text};
const draft=$('draft'),pair=$('pair'),drawer=$('drawer');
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
  $('state').textContent=paired?'已连接':'未连接';
  $('pairTitle').textContent=paired?'已连接本机 Rundo':'连接本机 Rundo';
  $('online').hidden=!paired;$('offline').hidden=paired;
  $('attach').disabled=working;
  $('open').disabled=working;
  $('hint').textContent=paired?'浏览器内发送':'仅此页可见';
  $('action').textContent=draft.value.trim()?'去 Rundo 核对':paired?'打开 Web IM':'连接本机';
  $('starters').hidden=!starters;$('starters').style.visibility=draft.value?'hidden':'visible';
  renderFeed();
}
function schedule(){
  clearTimeout(timer);
  if(paired&&refresh&&!document.hidden)timer=setTimeout(()=>sync(false),10000);
}
function showFeed(){
  if(!pair.open&&!drawer.open){renderFeed();drawer.showModal();}
}
function showPair(){
  if(!pair.open){
    $('pairError').textContent='';
    pair.showModal();
    if(!paired)$('code').focus();
  }
}
function clear(){
  epoch++;items=[];paired=false;working=false;stamp='';
  clearTimeout(timer);draw();
}
async function call(name,args={}){
  if(!ready)return {ok:false};
  try{
    const r=await app.callServerTool({name:'rundo.'+name,arguments:{view,...args}},{timeout:5500});
    return r.structuredContent||{ok:false};
  }catch{return {ok:false};}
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
  else if(!result.busy){clear();notice('连接已结束。请在终端按 d 重新配对。');return;}
  working=false;draw();schedule();
  if(manual&&result.busy)$('feedStatus').textContent='刷新太快，请稍后重试。';
}
async function openWeb(text,target){
  const message=value=>{if(target&&drawer.open)$('feedStatus').textContent=value;else notice(value)};
  if(!paired){showPair();return;}
  if(working){message('正在核对连接，请稍后再试。');return;}
  if(text&&(new TextEncoder().encode(text).length>12000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text))){
    notice('请去掉控制字符，草稿最多 12,000 字节。');return;
  }
  const at=epoch;working=true;$('send').disabled=true;
  const result=await call('open',target?{target}:text?{draft:text}:{});
  $('send').disabled=false;
  if(at!==epoch)return;
  working=false;
  if(result.ok)message(target?'已请求打开此任务。请在 Web IM 中核对。':text?'已请求打开浏览器。请核对草稿后手动发送。':'已请求在浏览器中打开 Web IM。');
  else if(result.expired)message('这条活动已变更，请刷新后重新选择。');
  else if(result.busy)message('请求较频繁，请稍后重试。');
  else{clear();message('未能确认是否打开。请先查看浏览器，再重新配对。');}
  schedule();
}
$('pairForm').onsubmit=async e=>{
  e.preventDefault();
  if(working)return;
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
  update(result.items);selected=items.some(t=>group(t)===0)?0:items.some(t=>group(t)===1)?1:items.length?2:0;
  draw();schedule();pair.close();notice(draft.value?'已连接。点击“去 Rundo 核对”继续，草稿暂未发送。':'');
  showFeed();
};
$('activity').onclick=showFeed;
$('connect').onclick=showPair;
$('refresh').onclick=()=>sync(true);
$('detail').onclick=()=>{drawer.close();if(paired)openWeb();else showPair()};
$('leave').onclick=()=>{pair.close();void disconnect();notice('已断开，草稿保留在此页面。')};
$('open').onclick=()=>{pair.close();void openWeb()};
pair.onclose=()=>{$('code').value='';if(working&&!paired)void disconnect()};
for(const b of document.querySelectorAll('[data-close]'))b.onclick=()=>b.closest('dialog').close();
for(const box of [drawer,pair])box.addEventListener('click',e=>{
  if(e.target!==box)return;
  const r=box.getBoundingClientRect();
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)box.close();
});
for(const b of document.querySelectorAll('[data-group]'))b.onclick=()=>{
  selected=Number(b.dataset.group);$('feed').scrollTop=0;renderFeed();
};
for(const b of document.querySelectorAll('[data-start]'))b.onclick=()=>{
  if(!draft.value)draft.value=b.dataset.start;
  draw();draft.focus();
};
draft.oninput=()=>{notice('');$('starters').style.visibility=draft.value?'hidden':'visible';$('action').textContent=draft.value.trim()?'去 Rundo 核对':paired?'打开 Web IM':'连接本机'};
draft.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&(e.ctrlKey||e.metaKey)){e.preventDefault();$('composer').requestSubmit()}};
$('composer').onsubmit=e=>{e.preventDefault();void openWeb(draft.value.trim()?draft.value:undefined)};
document.addEventListener('visibilitychange',schedule);
function theme(ctx={}){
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
app.onteardown=async()=>{await disconnect();return {}};
window.addEventListener('pagehide',()=>void disconnect());
theme();draw();
if(root.dataset.surface==='activity')showFeed();
app.connect().then(()=>{ready=true;theme(app.getHostContext())})
  .catch(()=>notice('桌面未完成连接，请从插件页面重新打开 Rundo。'));
