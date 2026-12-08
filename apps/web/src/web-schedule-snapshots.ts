// A separate view for imported synthetic evidence, never the runtime schedule controls.
export const webScheduleSnapshotsHtml=`
<section id="schedule-snapshot-panel" hidden aria-labelledby="schedule-snapshot-heading">
<h3 id="schedule-snapshot-heading">PostgreSQL 模拟巡检快照</h3>
<p>仅展示已记录的模拟快照。不会创建、停止或执行定时任务。</p>
<ul id="schedule-snapshot-items"></ul>
</section>`;

export const webScheduleSnapshotsScript=String.raw`
function clearScheduleSnapshots(){
  by('schedule-snapshot-panel').hidden=true;
  by('schedule-snapshot-items').textContent='';
}
function renderScheduleSnapshots(value){
  if(value?.v!==1||value.mockOnly!==true||value.readOnly!==true||value.executable!==false||
    typeof value.hasMore!=='boolean'||!Array.isArray(value.snapshots)||value.snapshots.length>16)
    throw Error('schedule snapshots');
  const seen=new Set(),labels={scheduled:'当时记录为已安排',stopped:'已停止',complete:'已结束'};
  const lines=value.snapshots.map(row=>{
    if(!row||typeof row.id!=='string'||!uuid.test(row.id)||seen.has(row.id)||
      !['readonly','observe'].includes(row.mode)||typeof row.state!=='string'||!Object.hasOwn(labels,row.state)||
      !Number.isInteger(row.issuedRuns)||!Number.isInteger(row.maxRuns)||row.maxRuns<1||row.maxRuns>8||
      row.issuedRuns<0||row.issuedRuns>row.maxRuns||typeof row.expired!=='boolean')throw Error('schedule snapshot');
    seen.add(row.id);
    return (row.mode==='observe'?'观察':'只读')+' · '+(row.expired?'快照已过期':labels[row.state])+
      ' · '+row.issuedRuns+'/'+row.maxRuns+' 次';
  });
  if(value.hasMore)lines.push('仅显示最近 16 条快照。');
  if(!lines.length)lines.push('没有可读取的巡检快照。');
  const list=by('schedule-snapshot-items');
  list.textContent='';
  for(const line of lines){
    const entry=document.createElement('li');entry.textContent=line;list.append(entry);
  }
  by('schedule-snapshot-panel').hidden=false;
}
`;
