import {webChildLogHtml,webChildLogScript} from './web-child-log.ts';
import {webTaskProvenanceHtml,webTaskProvenanceScript} from './web-task-provenance.ts';

export const webTaskTimelineHtml=`
<section aria-labelledby="timeline-heading"><h2 id="timeline-heading">任务时间线</h2>
<p>按接单、审批、执行和结束折叠。只显示已记录的状态事件，不是终端输出。</p>
<div id="web-timeline"></div></section>
${webTaskProvenanceHtml}`;

export const webMockExecutionHtml=`
<section id="mock-execution" hidden aria-labelledby="mock-execution-heading">
<h3 id="mock-execution-heading">当前节点的 Mock 执行记录</h3>
<p>最近 20 条已记录的状态，非终端输出。停止跟随不会取消任务。</p>
<div class="actions"><button type="button" id="execution-follow" disabled>跟随此节点</button>
<button type="button" id="execution-stop" disabled>停止跟随</button></div>
<p id="execution-status" role="status"></p>
<pre id="execution-records" aria-label="当前节点的模拟状态记录"></pre>
${webChildLogHtml}
</section>`;

export const webTaskTimelineScript=webChildLogScript+webTaskProvenanceScript+String.raw`
let timelineTask,timelineRows=[],mockExecutionTask,executionRun;
const timelineElement=by('web-timeline');
const timelineView=globalThis.rundoInboxView?.mountTimeline?.(timelineElement);
const timelineState={
  queued:['接单','已排队'],submitting:['执行','等待原执行确认'],running:['执行','正在执行'],
  cancel_requested:['取消','已请求取消，尚未确认停止'],cancelled:['结束','已取消'],
  succeeded:['结束','已完成'],failed:['结束','执行失败'],
};
const timelineApproval={pending:'待审批',approved:'已批准',rejected:'已拒绝',expired:'已过期',withdrawn:'已撤回'};
function timelineLabel(row){
  if(row.kind==='approval'&&Object.hasOwn(timelineApproval,row.state))return ['审批',timelineApproval[row.state]];
  if((row.kind==='state'||row.kind==='snapshot')&&Object.hasOwn(timelineState,row.state)){
    return row.kind==='snapshot'?['恢复快照',timelineState[row.state][1]]:timelineState[row.state];
  }
}
function resetTimelinePresentation(){
  clearChildLog();clearProvenance();
  if(timelineView)timelineView.clear();
  else timelineElement.textContent='';
}
function clearTimeline(){
  timelineTask=mockExecutionTask=undefined;timelineRows=[];resetTimelinePresentation();
  renderMockExecution();
}
function recordTimeline(id,rows){
  if(timelineTask!==id){timelineTask=id;timelineRows=[];resetTimelinePresentation();}
  const merged=new Map(timelineRows.map(row=>[row.seq,row]));
  for(const row of rows){
    if(!Number.isSafeInteger(row?.seq)||row.seq<1||!timelineLabel(row))continue;
    if(!merged.has(row.seq))merged.set(row.seq,{seq:row.seq,kind:row.kind,state:row.state});
  }
  timelineRows=[...merged.values()].sort((a,b)=>a.seq-b.seq).slice(-50);
  renderMockExecution();
  const chunks=[];
  for(const row of timelineRows){
    const [phase,label]=timelineLabel(row),last=chunks.at(-1);
    if(last?.phase===phase&&last.rows.at(-1).seq+1===row.seq)last.rows.push({seq:row.seq,label});
    else chunks.push({phase,rows:[{seq:row.seq,label}]});
  }
  if(timelineView){timelineView.render(chunks);return;}
  const box=timelineElement;
  const items=Array.from(box.children??[]);
  const focused=document.activeElement&&items.find(x=>x.firstElementChild===document.activeElement)?.id;
  const expanded=new Set(items.filter(x=>x.open).map(x=>x.id));
  box.textContent='';
  for(const chunk of chunks){
    const section=document.createElement('details'),heading=document.createElement('summary'),lines=document.createElement('ol');
    section.id='timeline-steps-'+chunk.rows[0].seq;
    section.open=expanded.has(section.id);
    heading.textContent=chunk.phase+' · '+chunk.rows.at(-1).label+'（'+chunk.rows.length+' 条）';
    for(const row of chunk.rows){
      const line=document.createElement('li');line.textContent='#'+row.seq+' '+row.label;lines.append(line);
    }
    section.append(heading);section.append(lines);box.append(section);
    if(section.id===focused)heading.focus();
  }
}

function renderMockExecution(){
  const visible=Boolean(token&&mockExecutionTask&&mockExecutionTask===timelineTask&&
    mockExecutionTask===selected?.id&&mockExecutionTask===target.value.trim());
  by('mock-execution').hidden=!visible;
  const following=visible&&Boolean(executionRun&&executionRun===operation);
  by('execution-follow').disabled=!visible||Boolean(operation);
  by('execution-stop').disabled=!following;
  by('execution-status').textContent=!visible?'':following?'正在跟随此节点的状态…':
    terminal.has(selected.state)?'节点已结束。':'未跟随；节点继续按原状态运行。';
  // This panel only reads the bounded, validated projection. No provider fields or text reach it.
  const records=visible?timelineRows.slice(-20).map(row=>'#'+row.seq+' '+timelineLabel(row).join(' · ')):[];
  by('execution-records').textContent=records.join('\n');
  childLogControls();provenanceControls();
}
`;
