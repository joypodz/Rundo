/** Chat navigation is deliberately independent of the execution/approval path.
 * Activity links select a task. Only its current detail can render an action. */
export const chatNavigationJs=String.raw`
const wide=window.matchMedia('(min-width:1040px) and (min-height:540px)');
const body=document.body,main=document.querySelector('main'),activities=$('activities');
const attentionText={task:'等你批准',plan:'等你确认计划',followup:'有补充待核对',read:'有资料访问请求',operation:'有操作待审批'};
function navState(){
  const open=body.classList.contains('nav-open');
  main.inert=open;activities.inert=open;
  $('sidebar').inert=!open;
  $('show-rail').setAttribute('aria-expanded',String(open));
}
function closeRail(focus=false){
  $('help').open=false;body.classList.remove('nav-open');navState();
  if(focus)$('show-rail').focus();
}
$('show-rail').addEventListener('click',()=>{
  closeCapsules();
  body.classList.add('nav-open');navState();$('hide-rail').focus();
});
$('hide-rail').addEventListener('click',()=>closeRail(true));
$('shade').addEventListener('click',()=>closeRail(true));
navState();
const schemes=[['light','浅色'],['dark','深色'],['','跟随系统']];
let scheme=window.matchMedia('(prefers-color-scheme: dark)').matches?0:1;
$('theme').addEventListener('click',()=>{
  const [mode,label]=schemes[scheme];
  if(mode)document.documentElement.dataset.theme=mode;
  else delete document.documentElement.dataset.theme;
  const prompt='切换外观，当前'+label;
  $('theme').title=prompt;$('theme').setAttribute('aria-label',prompt);
  scheme=(scheme+1)%schemes.length;
});
function paneState(){
  const open=activities.open;
  $('activity').setAttribute('aria-expanded',String(open));
  $('avatar').setAttribute('aria-expanded',String(open));
  $('avatar').title=open?'收起活动':'打开活动';
  $('avatar').setAttribute('aria-label','Rundo · '+$('avatar').title);
}
function closeActivity(focus=false){
  if(!activities.open)return;
  const follow=stickToEnd();
  activities.close();paneState();
  if(follow)anchorEnd();
  if(focus)$('activity').focus({preventScroll:true});
}
// A modal sheet on compact screens becomes a side-by-side pane on wide
// screens. Do not silently reopen historical titles across the breakpoint.
wide.addEventListener('change',()=>closeActivity(activities.contains(document.activeElement)));
paneState();
function sheet(id){
  closeRail();
  const next=$(id),side=next===activities&&wide.matches;
  for(const dialog of document.querySelectorAll('dialog.sheet[open]')){
    if(dialog===next)continue;
    if(dialog===activities)closeActivity();else dialog.close();
  }
  closeCapsules();
  if(next.open)return;
  const follow=stickToEnd();
  if(side)next.show();else next.showModal();
  if(next===activities)paneState();
  if(side&&follow)anchorEnd();
}
document.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.isComposing||event.key!=='Escape'||document.querySelector('dialog:modal'))return;
  if($('help').open){$('help').open=false;$('help').querySelector('summary').focus();}
  else if(body.classList.contains('nav-open'))closeRail(true);
  else if($('destination').open){closeCapsules();$('options').focus();}
  else if(activities.open){
    event.preventDefault();
    closeActivity(activities.contains(document.activeElement)||document.activeElement===body);
  }
});
document.addEventListener('pointerdown',event=>{
  if(!event.target.closest('#chat-destination')&&$('destination').open)closeCapsules();
  if(!event.target.closest('#chat-help'))$('help').open=false;
});
document.addEventListener('focusin',event=>{
  if($('destination').open&&!$('destination').contains(event.target))closeCapsules();
});
for(const dialog of document.querySelectorAll('dialog.sheet')){
  dialog.querySelector('[data-close]').addEventListener('click',()=>dialog===activities?closeActivity(true):dialog.close());
  dialog.addEventListener('click',event=>{
    if(event.target===dialog&&event.clientX<dialog.getBoundingClientRect().left)dialog.close();
  });
  dialog.addEventListener('close',()=>{
    if(!document.querySelector('dialog[open]')&&$('sidebar').inert&&document.activeElement===body)
      (dialog===activities&&who?$('activity'):$('show-rail')).focus({preventScroll:true});
  });
}
function canFill(){
  return Boolean(who)&&!sending&&!draft&&!checking&&!pendingId&&$('message').value==='';
}
function fillComposer(text){
  if(!canFill()){
    showStatus('已保留当前内容。请先处理草稿或核对上次委派。');
    $('message').focus();return false;
  }
  if(modelMode){resetDestination();ui();}
  markPreparedDraft();$('message').value=text;syncComposer();$('message').focus();
  showStatus('已填入草稿，尚未发送。');
  return true;
}
for(const button of $('suggestions').querySelectorAll('[data-seed]')){
  button.addEventListener('click',()=>fillComposer(button.dataset.seed));
}
let pagedActivity=false,activityInputs=false,activityLane='attention',activityAfter,activityRequest;
let showTitles=false;
const activityTime=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const activityDate=new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric'});
function dayStamp(d){
  return Date.UTC(d.getFullYear(),d.getMonth(),d.getDate());
}
function addDate(parent,timestamp){
  if(!Number.isSafeInteger(timestamp)||timestamp<=0||timestamp>=8.64e15)return '';
  const d=new Date(timestamp),key=dayStamp(d),today=new Date();
  if(parent.lastElementChild?.dataset.day!==String(key)){
    const delta=(dayStamp(today)-key)/86400000;
    const name=delta===0?'今天':delta===1?'昨天':(today.getFullYear()===d.getFullYear()?'':d.getFullYear()+'年')+activityDate.format(d);
    const heading=add(parent,'h3',name,'activity-date');
    heading.dataset.day=String(key);
  }
  return activityTime.format(d);
}
function setTitles(visible){
  showTitles=visible&&pagedActivity;
  $('titles').hidden=!pagedActivity;
  $('titles').setAttribute('aria-pressed',String(showTitles));
  $('titles').setAttribute('aria-label',showTitles?'隐藏标题':'显示标题');
  $('titles').title=showTitles?'隐藏标题':'本次打开期间显示任务标题';
}
const activityItems=new Map(),activityButtons=new Map();
let highlighted;
function clearActivityItems(){
  activityItems.clear();activityButtons.clear();highlighted=undefined;
}
function selectActivity(){
  if(highlighted===selected)return;
  activityButtons.get(highlighted)?.setAttribute('aria-current','false');
  highlighted=selected;
  activityButtons.get(highlighted)?.setAttribute('aria-current','true');
}
function describeLane(item){
  return item.attention?attentionText[item.attention]||'等你确认':item.cancellationRequested?'已请求停止':labels[item.state];
}
function laneOf(item){
  if(item.lane)return item.lane;
  return item.approval==='pending'||item.attention?'attention':runningStates.has(item.state)?'running':'history';
}
function hasLane(lane){
  const current=selected&&rows.get(selected);
  if(current?.loaded){
    const seen=lastItems.find(item=>item.id===selected&&item.state===current.state);
    const attention=current.gate?'task':current.planPending?'plan':current.state==='running'&&!current.stopping&&
      (current.operationPending?'operation':seen?.attention);
    if(laneOf({state:current.state,attention})===lane)return true;
  }
  return lastItems.some(it=>(it.id!==selected||!current?.loaded)&&laneOf(it)===lane);
}
function syncShell(){
  syncComposer();selectActivity();
  const empty=!selected&&!talks.length&&$('outgoing').hidden,connected=Boolean(who);
  body.classList.toggle('connected',connected);
  $('stage').dataset.empty=String(empty);
  if(empty)$('latest').hidden=true;
  const current=selected&&rows.get(selected);
  // Only the text the user typed in this open conversation can become its
  // heading. Never derive a name from an approval, a rule, or a stored reply.
  const heading=current?.inlineReply&&current.text&&Array.from(current.text.split(/[\r\n\u2028\u2029]/u,1)[0]).
    slice(0,42).join('').replace(/\p{C}/gu,' ').trim();
  $('heading').textContent=heading||(selected?'任务 '+selected.slice(0,8):'主会话');
  $('home').hidden=!viewingTask;$('new').hidden=viewingTask;
  $('activity').hidden=!connected;$('intro').hidden=connected;
  $('avatar').hidden=!connected||empty;
  $('acceptance').hidden=!who?.sample||!empty;
  $('policy').hidden=!connected||modelMode||Boolean(mainChat());
  $('commands').hidden=!connected||receiptFault;
  $('commands').disabled=!editableComposer()||readingFiles;
  for(const button of $('files').querySelectorAll('button'))button.disabled=!editableComposer()||readingFiles;
  syncRunBar(current);
  $('suggestions').hidden=!connected||Boolean(pendingId||draft);
  const count=hasLane('attention');
  const live=hasLane('running');
  const caption=count?'待处理':live?'进行中':'';
  if($('badge').textContent!==caption){
    $('badge').hidden=!caption;
    $('badge').textContent=caption;
    const entry=$('activity');
    entry.dataset.laneHint=count?'attention':live?'running':'';
    entry.title=caption?'活动 · '+caption:'活动';
    entry.setAttribute('aria-label',entry.title);
  }
}
function resetShell(){
  currentBudget=undefined;
  closeRail();$('help').open=false;
  for(const el of document.querySelectorAll('dialog.sheet[open]'))el.close();
  activityRequest?.abort();clearActivityItems();activityAfter=undefined;pagedActivity=false;activityInputs=false;
  $('activity-rows').replaceChildren();$('activity-note').textContent='';
  resetExtensions();stopWatch();resetProgress();
}
function emptyList(parent,title,note){
  const empty=add(parent,'div',undefined,'empty');add(empty,'strong',title);add(empty,'p',note);
}
function workspaceReview(parent,id,label){
  const link=add(parent,'a',label,'review-link');
  link.href=surface.workspacePath+'#rundo-task='+id;link.target='_blank';link.rel='noopener';
}
function activityItem(parent,item){
  const id=item.id,known=rows.get(id);
  const source=showTitles?known?.text||(typeof item.title==='string'?item.title:''):'';
  const title=source?Array.from(source.replace(/\s+/g,' ')).slice(0,42).join(''):'任务 '+id.slice(0,8);
  const date=addDate(parent,item.createdAt);
  const previous=parent.lastElementChild,group=add(parent,'div',undefined,'activity-entry');
  group.dataset.day=previous?.dataset.day||'';
  const pick=action(group,'',()=>{
    if(!wide.matches)closeActivity();
    void open(id);
  });
  pick.className='item';activityButtons.set(id,pick);
  if(id===selected)highlighted=selected;
  pick.dataset.state=laneOf(item);
  pick.setAttribute('aria-current',String(id===selected));
  const glyph=add(pick,'span',undefined,'activity-icon');
  const icon=item.state==='failed'||item.state==='cancelled'?item.state:pick.dataset.state;
  glyph.append($('lane-'+icon).content.cloneNode(true));
  if(icon==='failed')glyph.classList.add('failed');
  const line=add(pick,'span',undefined,'activity-copy');
  add(line,'strong',title);
  const hint=add(line,'span',undefined,'sub');
  add(hint,'span',describeLane(item),'activity-state');
  if(date)add(hint,'span',' · '+date);
  add(pick,'span','查看任务','sr');
  if(item.attention==='followup'&&activityInputs){
    action(group,'核对补充说明',async()=>{
      closeActivity();
      if(selected!==id||!rows.get(id)?.loaded)await open(id);
      const row=rows.get(id);
      if(selected===id&&row?.loaded)showProgress(row,'inputs');
    }).className='review-link';
  }else if(item.attention==='operation')operationAction(group,id);
  else if(item.attention&&item.attention!=='task')workspaceReview(group,id,'在工作台核对 ↗');
}
async function loadActivity(more=false,quiet=false){
  const session=who,lane=activityLane,panel=$('activities');
  if(!session||!panel.open||more&&!activityAfter)return;
  if(quiet&&(activityRequest||activityItems.size>40||$('activity-rows').scrollTop>0||$('activity-rows').contains(document.activeElement)))return;
  activityRequest?.abort();
  const job=new AbortController();activityRequest=job;
  const current=()=>same(session)&&activityRequest===job&&panel.open&&!job.signal.aborted;
  const list=$('activity-rows'),note=$('activity-note'),cursor=more?activityAfter:undefined;
  if(!quiet)note.textContent='正在读取活动…';
  if(!more&&!quiet){list.replaceChildren();clearActivityItems();activityAfter=undefined;$('more').hidden=true;}
  $('more').disabled=true;
  try{
    const data=pagedActivity?await request(session,tasks+'/activity?lane='+lane+(showTitles?'&titles=1':'')+(cursor?'&after='+encodeURIComponent(cursor):''),undefined,4500,job.signal):
      {items:parseHistory(await request(session,listPath,undefined,4500,job.signal)).filter(it=>laneOf(it)===lane)};
    if(!current())return;
    if(!Array.isArray(data.items)||data.items.length>40||!data.items.every(it=>it&&uuid.test(it.id)&&Object.hasOwn(labels,it.state)&&laneOf(it)===lane)||
      data.after!=null&&(typeof data.after!=='string'||data.after.length>128||data.after===cursor))throw Error('activity');
    const unchanged=quiet&&JSON.stringify(Array.from(activityItems.values()))===JSON.stringify(data.items);
    if(!unchanged){
      if(!more){list.replaceChildren();clearActivityItems();}
      for(const item of data.items)if(!activityItems.has(item.id)){activityItems.set(item.id,item);activityItem(list,item);}
      if(!activityItems.size)emptyList(list,{attention:'暂时不用处理',running:'当前没有进行中的任务',history:'还没有历史任务'}[lane],
        {attention:'需要你确认时，会出现在这里。',running:'交给 Agent 的任务可以在这里跟进。',history:'已结束的任务会保留在这里。'}[lane]);
    }
    activityAfter=data.after;
    note.textContent=(pagedActivity?'网页任务':'最近的网页任务')+' · 已显示 '+activityItems.size+' 项';
  }catch(e){
    if(current()){
      note.textContent='活动暂时不可用，请刷新重试。';
      if(e?.status===401)recover(session,e,'连接已失效。');
    }
  }finally{
    if(activityRequest===job){activityRequest=undefined;$('more').disabled=false;$('more').hidden=!activityAfter;}
  }
}
function showActivity(lane){
  if(!who||!['attention','running','history'].includes(lane))return;
  if(!$('activities').open)setTitles(false);
  sheet('activities');activityLane=lane;
  for(const el of $('activities').querySelectorAll('[data-lane]'))el.setAttribute('aria-pressed',String(el.dataset.lane===lane));
  void loadActivity();
}
function preferredActivity(){
  showActivity(['attention','running'].find(hasLane)||(lastItems.length?'history':'attention'));
}
$('view-progress').addEventListener('click',preferredActivity);
for(const entry of [$('activity'),$('avatar')])entry.addEventListener('click',()=>{
  if(activities.open)closeActivity();else preferredActivity();
});
for(const el of $('activities').querySelectorAll('[data-lane]'))el.addEventListener('click',()=>showActivity(el.dataset.lane));
$('refresh').addEventListener('click',()=>void loadActivity());
$('titles').addEventListener('click',()=>{setTitles(!showTitles);void loadActivity();});
$('more').addEventListener('click',()=>void loadActivity(true));
$('activities').addEventListener('close',()=>{
  if($('activities').open)return;
  paneState();
  setTitles(false);
  activityRequest?.abort();activityRequest=undefined;clearActivityItems();activityAfter=undefined;
  $('activity-rows').replaceChildren();
});
`;
