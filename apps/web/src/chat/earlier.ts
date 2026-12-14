/** Keep earlier inline replies moving independently of the selected task.
 * Never infer approval, completion, or delivery from this read. */
export const earlierRepliesJs=String.raw`
let tailEnabled=false,tailJob,tailJoin,tailRetry=0,tailFailures=0;
function stopEarlier(){
  clearTimeout(tailJoin);tailJoin=undefined;
  const job=tailJob;
  tailJob=undefined;
  if(job){clearTimeout(job.timer);job.stop.abort();}
}
function inMain(session){
  return same(session)&&!viewingTask&&!document.hidden&&!receiptFault;
}
function earlierRows(){
  return threadIds.filter(id=>id!==selected).map(id=>rows.get(id))
    .filter(row=>row?.inlineReply&&(!row.loaded||needsReplyRead(row)));
}
function eligibleEarlier(row){
  return row.loaded&&row.state==='running'&&row.startApproved&&!row.stopping&&!row.handoff&&
    row.phase!=='unconfirmed'&&!row.earlierRead&&!row.checkDetail&&row.after<128;
}
function refreshEarlier(session,row,tail){
  if(row.earlierRead)return;
  const ticket=focusTicket,complete=row.readComplete;
  const job=inspect(session,row,ticket,true,tail).then(()=>{
    if(inMain(session)&&focusTicket===ticket&&rows.get(row.id)===row){
      row.checkDetail=false;
      if(!complete&&row.readComplete&&row.state==='succeeded'&&row.output){
        row.newReply=true;noticeEarlier();
      }
    }
  }).catch(e=>{
    if(same(session)&&e?.status===401)recover(session,e,'连接已失效。');
  }).finally(()=>{
    if(row.earlierRead!==job)return;
    row.earlierRead=undefined;
    // Several starts may confirm together. Join them on one short timer,
    // without waiting for the selected turn's next 750–1500 ms refresh.
    if(!tailJoin&&tailEnabled&&tailRetry<=Date.now()&&inMain(session)&&eligibleEarlier(row)){
      tailJoin=setTimeout(()=>{tailJoin=undefined;if(inMain(session))syncEarlier(session);},20);
    }
  });
  row.earlierRead=job;
}
function syncEarlier(session,refresh=false){
  if(!inMain(session)){stopEarlier();return;}
  const earlier=earlierRows();
  if(tailJoin&&tailRetry>Date.now()&&earlier.length)return;
  const targets=tailEnabled&&tailRetry<=Date.now()?earlier.filter(eligibleEarlier).slice(-8):[];
  if(refresh)for(const row of earlier)if(!targets.includes(row))refreshEarlier(session,row);
  if(!targets.length){stopEarlier();return;}
  if(tailJob?.ticket===focusTicket&&targets.length===tailJob.rows.length&&targets.every((r,i)=>r===tailJob.rows[i]))return;
  stopEarlier();
  const job=tailJob={rows:targets,stop:new AbortController(),ticket:focusTicket};
  const current=()=>tailJob===job&&inMain(session)&&focusTicket===job.ticket;
  async function read(){
    if(!current())return;
    const cursors=targets.map(r=>r.after);
    const query=targets.map((r,i)=>'watch='+r.id+'.'+cursors[i]).join('&');
    try{
      const page=await request(session,tasks+'/chat-tail?'+query+(routingEnabled?'&turns=1':''),undefined,4000,job.stop.signal);
      if(!current())return;
      if(!Array.isArray(page.items)||page.items.length!==targets.length)throw Error('chat cursors');
      for(const [i,row] of targets.entries()){
        if(!eligibleEarlier(row)||rows.get(row.id)!==row||!row.inlineReply||row.after!==cursors[i])continue;
        const item=page.items[i];
        if(item?.id!==row.id||item.after!==cursors[i]||!Object.hasOwn(labels,item.state))throw Error('chat cursor');
        appendChunks(row,row.after,item.chunks,item.nextAfter);
        // Only the normal task detail can confirm a transition or unlock
        // review controls. A gap similarly falls back to the durable page.
        if(item.state!=='running'||row.after>=128||item.localPhase==='unconfirmed'){
          row.checkDetail=true;
          refreshEarlier(session,row,item);
        }else row.phase=item.localPhase;
      }
      tailFailures=0;
      paint();
      job.timer=setTimeout(()=>{
        if(!current())return;
        syncEarlier(session);
        if(current())void read();
      },45);
    }catch(e){
      if(!current())return;
      stopEarlier();
      if(e?.status===401){recover(session,e,'连接已失效。');return;}
      // Losing a read is common when a laptop switches networks. Rejoin
      // from the last rendered cursors before falling back to N detail polls.
      // A topic change, logout or hidden tab cancels this timer too.
      const pause=[80,250,1000][tailFailures++];
      if(pause!==undefined&&(!e?.status||e.status>=500)){
        tailRetry=Date.now()+pause;
        tailJoin=setTimeout(()=>{
          tailJoin=undefined;
          if(inMain(session)&&focusTicket===job.ticket){
            tailRetry=0;
            syncEarlier(session,true);
          }
        },pause);
        return;
      }
      tailRetry=Date.now()+5000;
      for(const row of targets)refreshEarlier(session,row);
    }
  }
  void read();
}
`;
