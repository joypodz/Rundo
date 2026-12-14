/** One owner activity feed and a paged view of each lane. The view retains
 * scroll position and exact focus while a particular task is being read. */
export const activityListJs=String.raw`
const laneNames={attention:'待我处理',running:'进行中',history:'历史'};
const activityRows=$('activity-rows'),activityNote=$('activity-note');
const activityTime=new Intl.DateTimeFormat('zh-CN',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const activityDate=new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric'});
const activityButtons=new Map(),activityRecords=new WeakMap();
let observedWork,activityWake,nextActivityCheck=0,markedActivity,activityLane='overview',activityReturn,activityRequest,activityPage,feedTop=0,feedOpener;
function showPane(name){
  clearTimeout(activityWake);observedWork=webWorkState();
  for(const pane of ['feed','inspector','progress'])$(pane).hidden=name!==pane;
  activities.setAttribute('aria-labelledby',name==='feed'?'activity-title':'chat-'+name+'-title');
}
function clearActivity(){
  activityRequest?.abort();activityRequest=activityPage=activityReturn=feedOpener=undefined;
  resetInspector();resetProgress();
  activitySource='all';activityLane='overview';feedTop=0;
  markedActivity=undefined;activityButtons.clear();activityRows.replaceChildren();activityNote.textContent='';
  $('more').hidden=true;setTitles(false);showPane('feed');
}
function setTitles(visible){
  const web=pagedActivity&&(activitySource==='web'||activitySource==='all');
  showTitles=visible&&web;
  const button=$('titles');
  button.hidden=!web;
  button.setAttribute('aria-pressed',String(showTitles));
  button.setAttribute('aria-label',showTitles?'隐藏标题':'显示标题');
  button.title=showTitles?'隐藏网页历史标题':'仅在本次查看期间显示网页历史标题';
}
function configureFeed(lane){
  activityLane=lane;
  $('activity-back').hidden=lane==='overview';
  document.getElementById('activity-title').textContent=laneNames[lane]||'活动';
  setTitles(showTitles);
  syncChannelTabs();
  showPane('feed');
}
// React to Web receipt changes without tying the pane to every output
// fragment. The server, not a local guess, determines membership and order.
function webWorkState(){
  const ids=inspector?[inspector.id]:threadIds;
  return ids.map(id=>{
    const row=rows.get(id);
    return row?.inlineReply?[id,row.state,!!row.gate,!!row.stopping,!!row.operationPending,!!row.planPending].join('/'):'';
  }).join(',');
}
function syncWebActivity(){
  if(!who||document.hidden||inspector?.item.source||!inspector&&(activitySource!=='all'&&activitySource!=='web'||activityPage?.paged))return;
  const next=webWorkState();
  if(next===observedWork)return;
  observedWork=next;clearTimeout(activityWake);
  const session=who,view=inspector;
  activityWake=setTimeout(()=>{
    if(!same(session)||!activities.open||document.hidden||view!==inspector)return;
    if(view)void refreshInspector(view);
    else void loadActivity(false,true);
  },120);
}
function selectActivity(){
  if(!activities.open)return;
  syncWebActivity();
  if(markedActivity===selected)return;
  activityButtons.get(markedActivity)?.setAttribute('aria-current','false');
  activityButtons.get(selected)?.setAttribute('aria-current','true');
  markedActivity=selected;
}
function dateLabel(timestamp){
  if(!Number.isSafeInteger(timestamp)||timestamp<=0||timestamp>=8.64e15)return '';
  const d=new Date(timestamp),today=new Date();
  const day=value=>Date.UTC(value.getFullYear(),value.getMonth(),value.getDate());
  const delta=(day(today)-day(d))/86400000;
  return delta===0?'今天':delta===1?'昨天':(today.getFullYear()===d.getFullYear()?'':d.getFullYear()+'年')+activityDate.format(d);
}
function activityName(item){
  if(item.source)return channelName(item);
  // Existing text is only eligible while the request is visible in this topic.
  // Stored prompts, attachments, approvals and IM text are never local labels.
  const live=threadIds.includes(item.id)&&rows.get(item.id);
  const raw=live?.inlineReply&&live.text||showTitles&&item.title;
  const line=typeof raw==='string'&&raw.split(/[\r\n\u2028\u2029]/u,1)[0].replace(/\p{C}/gu,' ').trim();
  const prefix=item.handoff?'接班任务 ':item.child?'子任务 ':'任务 ';
  return line?Array.from(line).slice(0,42).join(''):prefix+item.id.slice(0,8);
}
function activityGlyph(parent,item){
  const glyph=add(parent,'span',undefined,'activity-icon');
  const icon=item.attention?'attention':['failed','cancelled'].includes(item.state)?item.state:laneOf(item);
  glyph.append($('lane-'+icon).content.cloneNode(true));
  if(icon==='failed')glyph.classList.add('failed');
}
function activityItem(parent,item,overview,prior,duplicate){
  const pick=prior||action(parent,'',()=>{
    const current=activityRecords.get(pick);
    if(!pick.isConnected||!current||activityButtons.get(current.id)!==pick||!activities.open)return;
    void inspectActivity(current,pick);
  });
  if(prior){pick.replaceChildren();parent.append(pick);}
  activityRecords.set(pick,item);
  pick.className='item';activityButtons.set(item.id,pick);
  pick.dataset.state=laneOf(item);
  pick.setAttribute('aria-current',String(item.id===selected));
  activityGlyph(pick,item);
  const line=add(pick,'span',undefined,'activity-copy');
  const header=add(line,'span',undefined,'activity-line');
  add(header,'strong',activityName(item));
  const date=dateLabel(item.createdAt);
  if(date)add(header,'time',overview&&date!=='今天'?date:activityTime.format(item.createdAt));
  const hint=add(line,'span',undefined,'sub');
  add(hint,'span',describeLane(item),'activity-state');
  if(item.source){
    if(item.delivery==='sent')add(hint,'span',item.delivered==='answer'?' · 已回正文':item.delivered==='status'?' · 已回状态':' · 渠道已受理');
    else if(item.delivery==='reserved')add(hint,'span',' · 回传确认中');
    else if(item.delivery==='review'&&item.reminderHidden)add(hint,'span',' · 回传未确认');
    add(hint,'span',' · '+item.id.slice(0,8));
  }else{
    if(channelEnabled&&activitySource==='all')add(hint,'span',' · 网页');
    if(duplicate)add(hint,'span',' · '+item.id.slice(0,8));
  }
  add(pick,'span','查看任务概览','sr');
}
function validateActivity(items,limit,lane,im){
  if(!Array.isArray(items)||items.length>limit||!items.every(it=>it&&uuid.test(it.id)&&
    Object.hasOwn(labels,it.state)&&laneOf(it)===lane&&(!it.attention||Object.hasOwn(attentionText,it.attention))&&
    (it.source!==undefined?im!==false&&channelEnabled&&Object.hasOwn(channelNames,it.source)&&
      ['all','im',it.source].includes(activitySource)&&['direct','group'].includes(it.audience)&&it.title===undefined:
      im!==true&&['all','web'].includes(activitySource)&&(it.title===undefined||showTitles&&typeof it.title==='string'))))throw Error('activity');
}
function fallbackGroups(items){
  return Object.keys(laneNames).map(lane=>({lane,items:items.filter(item=>laneOf(item)===lane),more:false}));
}
async function readActivity(session,more,signal){
  const lane=activityLane,source=activitySource,overview=lane==='overview';
  const query=path=>request(session,path,undefined,4500,signal);
  if(!pagedActivity&&overview){
    const local=source==='all'||source==='web',channels=channelEnabled&&source!=='web';
    const filter=Object.hasOwn(channelNames,source)?'&source='+source:'';
    const [web,...pages]=await Promise.all([local?query(listPath):undefined,
      ...Object.keys(laneNames).map(key=>channels?query(tasks+'/origins?lane='+key+filter):undefined)]);
    const groups=fallbackGroups(web?parseHistory(web):[]);
    const seen=new Set();
    for(const [i,group] of groups.entries()){
      const foreign=pages[i];
      if(foreign)validateActivity(foreign.items,40,group.lane,true);
      const all=[...group.items,...foreign?.items||[]].filter(it=>{
        if(seen.has(it.id))return false;
        seen.add(it.id);return true;
      });
      const limit=group.lane==='attention'?6:4;
      group.items=all.slice(0,limit);group.more=all.length>limit||Boolean(foreign?.after);
    }
    return {groups};
  }
  const titles=showTitles?'&titles=1':'';
  if(overview&&pagedActivity){
    const data=await query(tasks+'/activity?lane=overview&source='+source+titles);
    if(!Array.isArray(data.groups)||data.groups.length!==3)throw Error('activity');
    for(const [i,group] of data.groups.entries()){
      if(group?.lane!==Object.keys(laneNames)[i]||typeof group.more!=='boolean')throw Error('activity');
      validateActivity(group.items,6,group.lane);
    }
    return {groups:data.groups};
  }
  const old=more?activityPage:undefined;
  async function read(name,enabled){
    const cursor=old?.after?.[name];
    if(!enabled||more&&!cursor)return;
    const im=name==='im';
    if(!im&&!pagedActivity)return {items:parseHistory(await query(listPath)).filter(item=>laneOf(item)===lane)};
    const filter=im?(Object.hasOwn(channelNames,source)?'&source='+source:''):titles;
    const data=await query(tasks+(im?'/origins':'/activity')+'?lane='+lane+filter+(cursor?'&after='+encodeURIComponent(cursor):''));
    validateActivity(data.items,40,lane,im);
    if(data.after!=null&&(typeof data.after!=='string'||!data.after||data.after.length>128||data.after===cursor))throw Error('activity');
    return data;
  }
  // Each source has its own order and cursor. A long Web history must not
  // consume the next IM cursor or displace a permission on a different lane.
  const [web,im]=await Promise.all([read('web',source==='web'||source==='all'),read('im',channelEnabled&&source!=='web')]);
  const items=new Map((old?.groups[0].items||[]).map(it=>[it.id,it]));
  for(const it of [...web?.items||[],...im?.items||[]])items.set(it.id,it);
  const all=[...items.values()];
  if(source==='all'&&channelEnabled)all.sort((a,b)=>(b.createdAt||0)-(a.createdAt||0)||b.id.localeCompare(a.id));
  return {groups:[{lane,items:all}],after:web?.after||im?.after?{web:web?.after,im:im?.after}:undefined};
}
function renderActivity(page){
  const fragment=document.createDocumentFragment(),overview=activityLane==='overview';
  const total=page.groups.reduce((n,g)=>n+g.items.length,0);
  // Distinguish independent tasks even when their short local labels match.
  const names=new Map();
  for(const {items} of page.groups)for(const item of items){
    if(item.source)continue;
    const label=activityName(item);
    names.set(label,(names.get(label)||0)+1);
  }
  const previous=new Map(activityButtons);
  activityButtons.clear();
  for(const {lane,items,more} of page.groups){
    if(overview){
      if(!items.length&&!more)continue;
      const heading=add(fragment,'div',undefined,'activity-group');
      const h=add(heading,'h3',lane==='history'?'最近完成':laneNames[lane]);
      if(items.length&&!more)add(h,'span',String(items.length));
      if(more||lane==='history'){
        const button=action(heading,lane==='history'?'全部历史 ›':'查看全部 ›',()=>{
          if(!button.isConnected)return;
          feedTop=activityRows.scrollTop;feedOpener=lane;
          configureFeed(lane);void loadActivity();$('activity-back').focus({preventScroll:true});
        });
        button.dataset.lane=lane;
      }
    }
    let day;
    for(const item of items){
      if(!overview){
        const name=dateLabel(item.createdAt);
        if(name&&name!==day)add(fragment,'h3',name,'activity-date');
        day=name;
      }
      if(!activityButtons.has(item.id))activityItem(fragment,item,overview,previous.get(item.id),names.get(activityName(item))>1);
    }
  }
  if(!total){
    const name={attention:'暂时不用处理',running:'当前没有进行中的任务',history:'还没有历史任务'}[activityLane];
    emptyList(fragment,name||'暂时不用处理',overview?'交给 Rundo 的任务会出现在这里。':'可以返回活动查看其他任务。');
  }
  markedActivity=selected;activityRows.replaceChildren(fragment);
  $('more').hidden=!page.after;
  activityNote.textContent=overview?'':(pagedActivity?'已显示 ':'最近的任务 · 已显示 ')+activityButtons.size+' 项';
}
// Returning to a deep page must not jump back to page one. Reconcile just
// the selected task, without copying its review, output or controls here.
function reconcilePagedActivity(v){
  const group=activityPage.groups[0],index=group.items.findIndex(item=>item.id===v.id);
  if(index>=0&&v.task&&!v.error){
    const {state,cancellationRequested}=v.task;
    const alert=v.delivery==='review'&&!v.origin?.reminderHidden;
    const attention=alert?'delivery':v.task.attention;
    const here=group.lane==='history'?!runningStates.has(state):laneOf({state,attention})===group.lane;
    if(!here)group.items.splice(index,1);
    else group.items[index]={...group.items[index],state,cancellationRequested,attention,
      ...(v.origin?{delivery:v.delivery,delivered:v.origin.delivered,reminderHidden:v.origin.reminderHidden}:{})};
  }
  renderActivity(activityPage);
}
async function loadActivity(more=false,quiet=false){
  const session=who;
  if(!session||!activities.open||$('feed').hidden||more&&!activityPage?.after)return;
  if(quiet===true){
    if(activityPage?.paged)return;
    if(activityRequest||activityRows.scrollTop>0||activityRows.contains(document.activeElement)){
      nextActivityCheck=0;return;
    }
  }
  nextActivityCheck=Date.now()+15000;
  activityRequest?.abort();
  const job=activityRequest=new AbortController();
  const current=()=>same(session)&&activityRequest===job&&activities.open&&!$('feed').hidden&&!job.signal.aborted;
  const old=activityPage,top=activityRows.scrollTop;
  if(!more&&!quiet){
    activityRows.replaceChildren();activityButtons.clear();activityPage=undefined;
    $('more').hidden=true;
  }
  if(!quiet){delete activityNote.dataset.failed;activityNote.textContent='正在读取活动…';}
  if(!quiet)$('more').disabled=true;
  try{
    const page=await readActivity(session,more,job.signal);
    if(!current())return;
    if(more)page.paged=true;
    if(quiet&&old===activityPage&&old&&!activityNote.dataset.failed&&JSON.stringify(old)===JSON.stringify(page))return;
    if(quiet===true&&(activityRows.contains(document.activeElement)||activityRows.scrollTop>0)){
      nextActivityCheck=0;return;
    }
    delete activityNote.dataset.failed;
    const focused=quiet==='return'&&Array.from(activityButtons).find(([,node])=>node===document.activeElement)?.[0];
    activityPage=page;renderActivity(page);
    if(focused)(activityButtons.get(focused)||$('refresh')).focus({preventScroll:true});
    activityRows.scrollTop=quiet||more?top:0;
    if(more){
      const known=new Set(old.groups[0].items.map(it=>it.id));
      const next=page.groups[0].items.find(it=>!known.has(it.id));
      if(next)activityButtons.get(next.id)?.focus();
    }
  }catch(e){
    if(current()){
      activityNote.dataset.failed='true';
      activityNote.textContent='活动暂时无法更新，请刷新重试。';
      if(e?.status===401)recover(session,e,'连接已失效。');
    }
  }finally{
    if(activityRequest===job){activityRequest=undefined;$('more').disabled=false;}
  }
}
function startPane(trigger){
  if(!activities.open){
    activityReturn=trigger||document.activeElement;
    if(activityReturn===body||!activityReturn?.closest('main'))activityReturn=$('activity');
    sheet('activities');
  }
}
function showActivity(lane,im=false,source=''){
  if(!who||!(Object.hasOwn(laneNames,lane)||lane==='overview')||im&&!channelEnabled)return;
  resetInspector();resetProgress();
  activitySource=im?(Object.hasOwn(channelNames,source)?source:'im'):lane==='overview'?'all':'web';
  setTitles(false);feedTop=0;feedOpener=undefined;
  configureFeed(lane);startPane();
  void loadActivity();
}
async function backToOverview(){
  const anchor=feedOpener;
  configureFeed('overview');
  await loadActivity();
  if(!activities.open||activityLane!=='overview'||$('feed').hidden)return;
  activityRows.scrollTop=feedTop;
  (anchor&&activityRows.querySelector('[data-lane="'+anchor+'"]')||$('refresh')).focus({preventScroll:true});
}
function preferredActivity(){showActivity('overview');}
$('view-progress').addEventListener('click',preferredActivity);
for(const entry of [$('activity'),$('avatar')])entry.addEventListener('click',()=>{
  if(activities.open)closeActivity();else preferredActivity();
});
$('activity-back').addEventListener('click',()=>void backToOverview());
$('channel-filter').addEventListener('change',event=>{
  activitySource=event.target.value;feedTop=0;
  setTitles(false);syncChannelTabs();void loadActivity();
});
$('refresh').addEventListener('click',()=>void loadActivity());
$('titles').addEventListener('click',()=>{setTitles(!showTitles);void loadActivity();});
$('more').addEventListener('click',()=>void loadActivity(true));
window.addEventListener('pagehide',()=>closeActivity());
activities.addEventListener('close',()=>{
  if(!activities.open){paneState();clearActivity();}
});
`;
