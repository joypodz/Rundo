import {channelActivityJs} from './channel-activity.ts';
import {activityListJs} from './activity-list.ts';
import {taskInspectorJs} from './task-inspector.ts';
/** The side pane has its own selection. It never owns the main reply stream. */
export const chatNavigationJs=String.raw`
const wide=window.matchMedia('(min-width:1040px) and (min-height:540px)');
const body=document.body,main=document.querySelector('main'),activities=$('activities');
const attentionText={task:'等你批准',plan:'等你确认计划',followup:'有补充待核对',read:'有资料访问请求',operation:'有操作待审批',delivery:'回传待核对'};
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
function reflowActivity(change){
  const stage=$('stage'),pinned=stickToEnd();
  const restore=pinned?null:readingPosition(threadIds.map(id=>rows.get(id)).filter(Boolean));
  const first=!restore&&!pinned&&Array.from($('thread').children).find(item=>
    item.getBoundingClientRect().bottom>stage.getBoundingClientRect().top);
  const top=first&&first.getBoundingClientRect().top;
  change();
  if(pinned)anchorEnd();
  else if(restore)restore();
  else if(first?.isConnected)stage.scrollTop+=first.getBoundingClientRect().top-top;
}
function closeActivity(focus=false){
  if(!activities.open)return;
  const from=activityReturn;
  reflowActivity(()=>activities.close());
  clearActivity();paneState();
  if(who)syncSupplementAction(rows.get(selected));
  if(focus)(from?.isConnected&&!from.closest('[hidden]')?from:$('activity')).focus({preventScroll:true});
}
function backActivity(){
  if(progressView){
    const owner=progressView.owner;
    if(!owner)return false;
    const tab=progressView.tab;
    resetProgress();showPane('inspector');
    ($('facts').querySelector('[data-progress="'+tab+'"]')||$('inspector-back')).focus({preventScroll:true});
  }else if(inspector){
    if(!inspector.fromList&&!inspector.parent)return false;
    backToFeed();
  }else if(activityLane!=='overview')backToOverview();
  else return false;
  return true;
}
activities.addEventListener('cancel',event=>{
  event.preventDefault();
  if(!backActivity())closeActivity(true);
});
// A modal sheet on compact screens becomes a side-by-side pane on wide
// screens. Do not silently reopen historical titles across the breakpoint.
wide.addEventListener('change',()=>{
  if(!activities.open)return;
  const focused=activities.contains(document.activeElement)&&document.activeElement;
  if(showTitles){closeActivity(!!focused);return;}
  const pane=activities.querySelector('.activity-pane:not([hidden]) .sheet-content');
  const top=pane?.scrollTop;
  reflowActivity(()=>{
    activities.close();
    if(wide.matches)activities.show();else activities.showModal();
    if(focused)focused.focus({preventScroll:true});
    if(pane)pane.scrollTop=top;
  });
});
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
  if(side)reflowActivity(()=>next.show());else next.showModal();
  if(next===activities)paneState();
}
document.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.isComposing||event.key!=='Escape'||document.querySelector('dialog:modal'))return;
  if($('help').open){$('help').open=false;$('help').querySelector('summary').focus();}
  else if(body.classList.contains('nav-open'))closeRail(true);
  else if($('destination').open){closeCapsules();$('options').focus();}
  else if(activities.open){
    event.preventDefault();
    if(!backActivity())closeActivity(activities.contains(document.activeElement)||document.activeElement===body);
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
  for(const close of dialog.querySelectorAll('[data-close]'))close.addEventListener('click',()=>dialog===activities?closeActivity(true):dialog.close());
  dialog.addEventListener('click',event=>{
    if(event.target===dialog&&event.clientX<dialog.getBoundingClientRect().left){
      if(dialog===activities)closeActivity(true);else dialog.close();
    }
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
let pagedActivity=false,activityInputs=false,activitySource='all',showTitles=false;
${channelActivityJs}
${activityListJs}
${taskInspectorJs}
function describeLane(item){
  return item.attention?attentionText[item.attention]||'等你确认':item.cancellationRequested?'已请求停止':labels[item.state];
}
function laneOf(item){
  if(item.lane)return item.lane;
  return item.approval==='pending'||item.attention?'attention':runningStates.has(item.state)?'running':'history';
}
function hasLane(lane){
  const current=selected&&rows.get(selected);
  if(current?.loaded&&!current.origin){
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
  const count=hasLane('attention')||channelCount('attention');
  const live=hasLane('running')||channelCount('running');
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
  configureChannels(false);
  currentBudget=undefined;
  closeRail();$('help').open=false;
  for(const el of document.querySelectorAll('dialog.sheet[open]'))el.close();
  clearActivity();pagedActivity=false;activityInputs=false;
  resetExtensions();stopWatch();
}
function emptyList(parent,title,note){
  const empty=add(parent,'div',undefined,'empty');add(empty,'strong',title);add(empty,'p',note);
}
function workspaceReview(parent,id,label){
  const link=add(parent,'a',label,'review-link');
  link.href=surface.workspacePath+'#rundo-task='+id;link.target='_blank';link.rel='noopener';
  return link;
}
`;
