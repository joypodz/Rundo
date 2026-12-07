export const webTaskScheduleHtml=`
<section aria-labelledby="schedule-heading"><h2 id="schedule-heading">只读定时任务</h2>
<p>仅 SQLite Mock 预览，服务端显式启用后可用。不调用真实服务。</p>
<button id="schedule-list" disabled>读取定时任务</button><ul id="schedule-items"></ul>
<form id="schedule-form" autocomplete="off">
<label for="schedule-prompt">定时任务内容</label><textarea id="schedule-prompt" maxlength="3000" rows="2" required></textarea>
<label for="schedule-seconds">间隔秒数</label><input id="schedule-seconds" type="number" min="5" max="86400" value="60" required>
<label for="schedule-runs">最多运行次数</label><input id="schedule-runs" type="number" min="1" max="8" value="1" required>
<button id="schedule-save" type="submit" disabled>添加只读 Mock 定时任务</button>
</form></section>`;

export const webTaskScheduleScript=String.raw`
let scheduleDraft,scheduleEnabled=false,scheduleItems=new Set();
const schedulePath='/v1/mock/schedules';
function resetSchedules(){
  scheduleDraft=undefined;scheduleEnabled=false;scheduleItems=new Set();
  by('schedule-items').textContent='';by('schedule-prompt').value='';
  by('schedule-seconds').value='60';by('schedule-runs').value='1';
}
function scheduleControls(ready){
  by('schedule-list').disabled=!ready;by('schedule-save').disabled=!(ready&&scheduleEnabled);
}
async function listSchedules(run,check){
  if(check){
    const capability=await request(run,'/v1/mock/capabilities');
    scheduleEnabled=capability?.mode==='mock-only'&&capability.local?.schedules===true;
    if(!scheduleEnabled){by('schedule-items').textContent='';scheduleItems=new Set();return '当前预览未启用定时任务。';}
  }
  const {schedules}=await request(run,schedulePath);
  if(!Array.isArray(schedules)||schedules.length>16)throw Error('schedules');
  const list=by('schedule-items');list.textContent='';scheduleItems=new Set();
  for(const row of schedules){
    if(!row||!uuid.test(row.id)||row.mode!=='readonly'||!['scheduled','stopped','complete'].includes(row.state)||
      !Number.isInteger(row.issuedRuns)||!Number.isInteger(row.maxRuns)||row.issuedRuns<0||row.issuedRuns>row.maxRuns||row.maxRuns>8)
      throw Error('schedule');
    scheduleItems.add(row.id);
    const item=document.createElement('li');
    item.textContent=row.id+' · '+row.state+' · '+row.issuedRuns+'/'+row.maxRuns+' 次 ';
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
  return schedules.length?'已读取只读定时任务。':'没有定时任务。';
}
by('schedule-list').addEventListener('click',()=>act(run=>listSchedules(run,true)));
by('schedule-form').addEventListener('submit',event=>{
  event.preventDefault();
  const prompt=by('schedule-prompt').value.trim();
  const intervalSeconds=Number(by('schedule-seconds').value),maxRuns=Number(by('schedule-runs').value);
  if(!scheduleEnabled||!prompt||prompt.length>3000||!Number.isInteger(intervalSeconds)||intervalSeconds<5||intervalSeconds>86400||
    !Number.isInteger(maxRuns)||maxRuns<1||maxRuns>8)return;
  return act(async run=>{
    const fingerprint=JSON.stringify([prompt,intervalSeconds,maxRuns]);
    if(scheduleDraft?.fingerprint!==fingerprint)scheduleDraft={fingerprint,requestId:crypto.randomUUID()};
    await request(run,schedulePath,'POST',{requestId:scheduleDraft.requestId,mode:'readonly',prompt,intervalSeconds,maxRuns});
    scheduleDraft=undefined;by('schedule-prompt').value='';
    await listSchedules(run,false);
    return '已保存只读定时任务。';
  });
});
`;
