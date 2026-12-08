import {webScheduleSnapshotsHtml,webScheduleSnapshotsScript} from './web-schedule-snapshots.ts';

export const webTaskScheduleHtml=`
<section aria-labelledby="schedule-heading"><h2 id="schedule-heading">定时巡检</h2>
<p>仅 Mock 预览。SQLite 巡检和 PostgreSQL 只读快照分别显式启用，不调用真实服务。</p>
<button id="schedule-list" disabled>读取定时任务</button><div id="schedule-list-view"><ul id="schedule-items" aria-label="SQLite 模拟巡检计划"></ul></div>
<h3>观察提议（不执行）</h3><div id="observe-proposal-view"><ul id="schedule-observations" aria-label="待人工复核的模拟观察提议"></ul></div>
<form id="schedule-form" autocomplete="off">
<label for="schedule-prompt">定时任务内容</label><textarea id="schedule-prompt" maxlength="3000" rows="2" required></textarea>
<label for="schedule-seconds">间隔秒数</label><input id="schedule-seconds" type="number" min="5" max="86400" value="60" required>
<label for="schedule-runs">最多运行次数</label><input id="schedule-runs" type="number" min="1" max="8" value="1" required>
<label for="schedule-mode">巡检方式</label><select id="schedule-mode">
<option value="readonly">只读 Mock 任务</option><option value="observe">观察：仅留下待复核提议</option></select>
<button id="schedule-save" type="submit" disabled>添加 Mock 定时任务</button>
</form>
${webScheduleSnapshotsHtml}</section>`;

export const webTaskScheduleScript=webScheduleSnapshotsScript+String.raw`
let scheduleDraft,scheduleEnabled=false,scheduleRows=new Map(),scheduleScope=0,scheduleEpoch=0;
const schedulePath='/v1/mock/schedules';
const observePath='/v1/mock/observe-proposals';
const scheduleListView=inboxView?globalThis.rundoInboxView.mountScheduleList?.(by('schedule-list-view')):null;
function clearScheduleList(){
  scheduleEpoch++;scheduleRows=new Map();renderScheduleList(false);
}
function renderScheduleList(ready){
  const epoch=scheduleEpoch,credential=token,enabled=Boolean(ready&&token&&scheduleEnabled);
  const rows=[...scheduleRows.entries()].map(([id,row])=>({
    id,label:id+' · '+row.modeLabel+' · '+row.stateLabel+' · '+row.count+' 次',
    stoppable:row.state==='scheduled',hasLast:Boolean(row.lastTaskId),
  }));
  const stop=id=>scheduleAction('stop',id,epoch,credential);
  const openLast=id=>scheduleAction('last',id,epoch,credential);
  if(scheduleListView){scheduleListView.render({rows,enabled,stop,openLast});return;}
  const list=by('schedule-items');list.textContent='';
  for(const row of rows){
    const item=document.createElement('li');item.textContent=row.label+' ';
    for(const [allowed,label,actOn] of [[row.stoppable,'停止定时任务',stop],[row.hasLast,'查看上次任务',openLast]]){
      if(!allowed)continue;
      const button=document.createElement('button');button.type='button';button.textContent=label;button.disabled=!enabled;
      button.addEventListener('click',()=>actOn(row.id));item.append(button);
    }
    list.append(item);
  }
}
function scheduleAction(action,id,epoch,credential){
  const scope=scheduleScope;
  const current=()=>scope===scheduleScope&&epoch===scheduleEpoch&&token===credential&&Boolean(token&&scheduleEnabled);
  if(operation||!current())return;
  const row=scheduleRows.get(id);if(!row)return;
  if(action==='last'&&row.lastTaskId){target.value=row.lastTaskId;return view();}
  if(action!=='stop'||row.state!=='scheduled')return;
  return act(async run=>{
    clearScheduleList();
    const receipt=await request(run,schedulePath+'/'+id+'/stop','POST');
    if(scope!==scheduleScope||token!==credential||run.signal.aborted||!scheduleEnabled)return '原巡检列表已关闭。';
    if(receipt?.schedule?.id!==id||!['stopped','complete'].includes(receipt.schedule.state))throw Error('schedule stop result');
    await listSchedules(run,false);
    return receipt.schedule.state==='complete'?'这个巡检已结束；已经提交的任务不受影响。':
      '以后不再触发；已经提交的任务不受影响。';
  });
}

const observeView=inboxView?globalThis.rundoInboxView.mountObserveProposals?.(by('observe-proposal-view')):null;
let observeEpoch=0,observeRows=[],observeLoaded=false,observeMore=false;
function clearObservations(){
  observeEpoch++;observeRows=[];observeLoaded=false;observeMore=false;
  renderObservations(false);
}
function renderObservations(ready){
  const epoch=observeEpoch,credential=token;
  const dismissEnabled=Boolean(ready&&token&&scheduleEnabled&&observeLoaded);
  const dismiss=id=>dismissObservation(id,epoch,credential);
  if(observeView){observeView.render({rows:observeRows,hasMore:observeMore,loaded:observeLoaded,dismissEnabled,dismiss});return;}
  const list=by('schedule-observations');list.textContent='';
  for(const row of observeRows){
    const item=document.createElement('li');item.textContent='待人工复核：'+row.suggestion+' ';
    const hide=document.createElement('button');hide.type='button';hide.disabled=!dismissEnabled;hide.textContent='忽略这条观察提议';
    hide.addEventListener('click',()=>dismiss(row.id));item.append(hide);list.append(item);
  }
  if(observeMore||observeLoaded&&!observeRows.length){
    const note=document.createElement('li');
    note.textContent=observeMore?'还有观察提议；可忽略已查阅的条目继续看。':'暂无待复核的观察提议。';
    list.append(note);
  }
}
function dismissObservation(id,epoch,credential){
  const current=()=>epoch===observeEpoch&&token===credential&&Boolean(token&&scheduleEnabled)&&observeRows.some(row=>row.id===id);
  if(operation||!current())return;
  return act(async run=>{
    const receipt=await request(run,observePath+'/'+id+'/dismiss','POST');
    if(!current())return '原提议列表已关闭。';
    if(receipt?.id!==id||receipt.dismissed!==true)throw Error('observe dismissal');
    clearObservations();
    await listObservations(run);
    return '已忽略提议，未执行任务。';
  });
}

function resetSchedules(){
  scheduleScope++;clearScheduleSnapshots();by('schedule-form').hidden=false;
  scheduleDraft=undefined;scheduleEnabled=false;
  clearScheduleList();clearObservations();by('schedule-mode').value='readonly';by('schedule-prompt').value='';
  by('schedule-seconds').value='60';by('schedule-runs').value='1';
}
function scheduleControls(ready){
  by('schedule-list').disabled=!ready;by('schedule-save').disabled=by('schedule-mode').disabled=!(ready&&scheduleEnabled);
  renderScheduleList(ready);renderObservations(ready);
}
async function listObservations(run){
  clearObservations();
  const epoch=observeEpoch,scope=scheduleScope,credential=token;
  const result=await request(run,observePath);
  if(epoch!==observeEpoch||scope!==scheduleScope||token!==credential||run.signal.aborted||!scheduleEnabled)
    throw Error('stale observe proposals');
  const seen=new Set();
  if(result?.mockOnly!==true||result.executed!==false||typeof result.hasMore!=='boolean'||!Array.isArray(result.proposals)||
    result.proposals.length>20||!result.proposals.every(x=>{
      if(!x||typeof x.id!=='string'||!uuid.test(x.id)||seen.has(x.id)||typeof x.scheduleId!=='string'||!uuid.test(x.scheduleId)||
        !Number.isInteger(x.run)||x.run<1||x.run>8||typeof x.suggestion!=='string'||x.suggestion.length>3000)return false;
      seen.add(x.id);return true;
    }))throw Error('proposals');
  observeRows=result.proposals.map(({id,suggestion})=>({id,suggestion}));
  observeLoaded=true;observeMore=result.hasMore;
  renderObservations(false);
}
async function listSchedules(run,check){
  const scope=scheduleScope,credential=token;
  const current=()=>scheduleScope===scope&&token===credential&&!run.signal.aborted;
  clearScheduleList();
  if(check){
    clearScheduleSnapshots();by('schedule-form').hidden=false;
    scheduleEnabled=false;clearObservations();
    const capability=await request(run,'/v1/mock/capabilities');
    if(!current())throw Error('stale schedules');
    const mock=capability?.mode==='mock-only'&&capability.realProviders===false;
    scheduleEnabled=mock&&capability.local?.schedules===true&&capability.storage==='sqlite';
    if(mock&&capability.storage==='postgres'&&capability.local?.schedules===false&&capability.local?.scheduleSnapshots===true){
      by('schedule-form').hidden=true;
      const snapshot=await request(run,'/v1/mock/schedule-snapshots');
      if(!current())throw Error('stale schedule snapshots');
      renderScheduleSnapshots(snapshot);
      return '已读取只读巡检快照，不启动定时任务。';
    }
    if(!scheduleEnabled)return '当前预览未启用定时任务。';
  }
  if(!scheduleEnabled)throw Error('SQLite Mock schedule unavailable');
  const epoch=scheduleEpoch;
  const {schedules}=await request(run,schedulePath);
  if(!current()||epoch!==scheduleEpoch||!scheduleEnabled)throw Error('stale schedule list');
  if(!Array.isArray(schedules)||schedules.length>16)throw Error('schedules');
  const rows=new Map(),labels={scheduled:'已安排',stopped:'已停止',complete:'已结束'};
  for(const row of schedules){
    if(!row||typeof row.id!=='string'||!uuid.test(row.id)||rows.has(row.id)||!['readonly','observe'].includes(row.mode)||
      typeof row.state!=='string'||!Object.hasOwn(labels,row.state)||!Number.isInteger(row.issuedRuns)||!Number.isInteger(row.maxRuns)||
      row.issuedRuns<0||row.issuedRuns>row.maxRuns||row.maxRuns<1||row.maxRuns>8||
      (row.lastTaskId!=null&&(typeof row.lastTaskId!=='string'||!uuid.test(row.lastTaskId))))throw Error('schedule');
    rows.set(row.id,{modeLabel:row.mode==='observe'?'观察':'只读',state:row.state,stateLabel:labels[row.state],
      count:row.issuedRuns+'/'+row.maxRuns,lastTaskId:row.mode==='readonly'&&row.issuedRuns>0?row.lastTaskId:undefined});
  }
  scheduleRows=rows;renderScheduleList(false);
  await listObservations(run);
  return schedules.length?'已读取定时任务。':'没有定时任务。';
}
by('schedule-list').addEventListener('click',()=>act(run=>listSchedules(run,true)));
by('schedule-form').addEventListener('submit',event=>{
  event.preventDefault();
  const prompt=by('schedule-prompt').value.trim(),mode=by('schedule-mode').value;
  const intervalSeconds=Number(by('schedule-seconds').value),maxRuns=Number(by('schedule-runs').value);
  if(!scheduleEnabled||!['readonly','observe'].includes(mode)||!prompt||prompt.length>3000||!Number.isInteger(intervalSeconds)||intervalSeconds<5||intervalSeconds>86400||
    !Number.isInteger(maxRuns)||maxRuns<1||maxRuns>8)return;
  return act(async run=>{
    const fingerprint=JSON.stringify([mode,prompt,intervalSeconds,maxRuns]);
    if(scheduleDraft?.fingerprint!==fingerprint)scheduleDraft={fingerprint,requestId:crypto.randomUUID()};
    await request(run,schedulePath,'POST',{requestId:scheduleDraft.requestId,mode,prompt,intervalSeconds,maxRuns});
    scheduleDraft=undefined;by('schedule-prompt').value='';
    await listSchedules(run,false);
    return mode==='observe'?'已保存观察巡检，只生成提议。':'已保存只读定时任务。';
  });
});
`;
