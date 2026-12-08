import {webScheduleSnapshotsHtml,webScheduleSnapshotsScript} from './web-schedule-snapshots.ts';

export const webTaskScheduleHtml=`
<section aria-labelledby="schedule-heading"><h2 id="schedule-heading">定时巡检</h2>
<p>仅 Mock 预览。SQLite 巡检和 PostgreSQL 只读快照分别显式启用，不调用真实服务。</p>
<button id="schedule-list" disabled>读取定时任务</button><ul id="schedule-items"></ul>
<h3>观察提议（不执行）</h3><ul id="schedule-observations"></ul>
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
let scheduleDraft,scheduleEnabled=false,scheduleItems=new Set(),scheduleScope=0;
const schedulePath='/v1/mock/schedules';
function resetSchedules(){
  scheduleScope++;clearScheduleSnapshots();by('schedule-form').hidden=false;
  scheduleDraft=undefined;scheduleEnabled=false;scheduleItems=new Set();
  by('schedule-items').textContent='';by('schedule-observations').textContent='';by('schedule-mode').value='readonly';by('schedule-prompt').value='';
  by('schedule-seconds').value='60';by('schedule-runs').value='1';
}
function scheduleControls(ready){
  by('schedule-list').disabled=!ready;by('schedule-save').disabled=by('schedule-mode').disabled=!(ready&&scheduleEnabled);
}
async function listObservations(run){
  const result=await request(run,'/v1/mock/observe-proposals'),list=by('schedule-observations');
  if(result?.mockOnly!==true||result.executed!==false||typeof result.hasMore!=='boolean'||!Array.isArray(result.proposals)||
    result.proposals.length>20||!result.proposals.every(x=>x&&uuid.test(x.id)&&uuid.test(x.scheduleId)&&
      Number.isInteger(x.run)&&x.run>=1&&x.run<=8&&typeof x.suggestion==='string'&&x.suggestion.length<=3000))throw Error('proposals');
  list.textContent='';
  for(const proposal of result.proposals){
    const item=document.createElement('li');
    item.textContent='待人工复核：'+proposal.suggestion+' ';
    const hide=document.createElement('button');hide.type='button';hide.textContent='忽略这条观察提议';
    hide.addEventListener('click',()=>act(async active=>{
      await request(active,'/v1/mock/observe-proposals/'+proposal.id+'/dismiss','POST');
      await listObservations(active);
      return '已忽略提议，未执行任务。';
    }));
    item.append(hide);list.append(item);
  }
  if(result.hasMore){const more=document.createElement('li');more.textContent='还有观察提议；可忽略已查阅的条目继续看。';list.append(more);}
}
async function listSchedules(run,check){
  const scope=scheduleScope,credential=token;
  const current=()=>scheduleScope===scope&&token===credential&&!run.signal.aborted;
  if(check){
    clearScheduleSnapshots();by('schedule-form').hidden=false;
    scheduleEnabled=false;scheduleItems=new Set();
    by('schedule-items').textContent='';by('schedule-observations').textContent='';
    const capability=await request(run,'/v1/mock/capabilities');
    if(!current())throw Error('stale schedules');
    const mock=capability?.mode==='mock-only'&&capability.realProviders===false;
    scheduleEnabled=mock&&capability.local?.schedules===true&&capability.storage!=='postgres';
    if(mock&&capability.storage==='postgres'&&capability.local?.schedules===false&&capability.local?.scheduleSnapshots===true){
      by('schedule-form').hidden=true;
      const snapshot=await request(run,'/v1/mock/schedule-snapshots');
      if(!current())throw Error('stale schedule snapshots');
      renderScheduleSnapshots(snapshot);
      return '已读取只读巡检快照，不启动定时任务。';
    }
    if(!scheduleEnabled){by('schedule-items').textContent='';by('schedule-observations').textContent='';scheduleItems=new Set();return '当前预览未启用定时任务。';}
  }
  const {schedules}=await request(run,schedulePath);
  if(!Array.isArray(schedules)||schedules.length>16)throw Error('schedules');
  const list=by('schedule-items');list.textContent='';scheduleItems=new Set();
  for(const row of schedules){
    if(!row||!uuid.test(row.id)||!['readonly','observe'].includes(row.mode)||!['scheduled','stopped','complete'].includes(row.state)||
      !Number.isInteger(row.issuedRuns)||!Number.isInteger(row.maxRuns)||row.issuedRuns<0||row.issuedRuns>row.maxRuns||row.maxRuns>8)
      throw Error('schedule');
    scheduleItems.add(row.id);
    const item=document.createElement('li');
    item.textContent=row.id+' · '+(row.mode==='observe'?'观察':'只读')+' · '+row.state+' · '+row.issuedRuns+'/'+row.maxRuns+' 次 ';
    if(row.state==='scheduled'){
      const stop=document.createElement('button');stop.type='button';stop.textContent='停止定时任务';
      stop.addEventListener('click',()=>{
        if(!scheduleItems.has(row.id)||!scheduleEnabled)return;
        return act(async active=>{
          await request(active,schedulePath+'/'+row.id+'/stop','POST');
          await listSchedules(active,false);
          return '以后不再触发；已经提交的任务不受影响。';
        });
      });
      item.append(stop);
    }
    if(uuid.test(row.lastTaskId??'')){
      const last=document.createElement('button');last.type='button';last.textContent='查看上次任务';
      last.addEventListener('click',()=>{if(operation||!token||!scheduleItems.has(row.id))return;target.value=row.lastTaskId;return view();});
      item.append(last);
    }
    list.append(item);
  }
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
