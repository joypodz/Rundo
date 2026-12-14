import {replyViewJs} from './reply-view.ts';

/** One foreground subscription. Scrolling, cursor recovery and historical
 * visibility belong to this chat, never to an extension or a global cache. */
export const chatWatchJs=String.raw`
${replyViewJs}
let watch;
function stopWatch(){
  if(watch){
    const row=rows.get(watch.id);
    watch.stop.abort();watch=undefined;
    if(row?.preview)setPreview(row,'');
  }
}
function stickToEnd(){
  const stage=$('stage');
  return stage.scrollHeight-stage.scrollTop-stage.clientHeight<64;
}
function anchorEnd(){
  const stage=$('stage');
  stage.scrollTop=stage.scrollHeight;
  $('latest').hidden=true;
}
// A reply above the viewport deserves a way back, not a scroll jump or a
// second copy of its text. Keep only tab-local flags on the active topic.
let resultFrame;
function noticeEarlier(){
  if(resultFrame||$('results').hidden&&!threadIds.some(id=>rows.get(id)?.newReply))return;
  resultFrame=requestAnimationFrame(()=>{
    resultFrame=undefined;
    const button=$('results');
    const unread=who&&!viewingTask&&!document.hidden?threadIds.map(id=>rows.get(id)).filter(r=>r?.newReply&&r.inlineReply):[];
    if(unread.length){
      const top=$('stage').getBoundingClientRect().top+24;
      const bottom=$('form').getBoundingClientRect().top-60;
      for(const row of unread){
        const visible=row.liveText?.getBoundingClientRect();
        if(visible&&visible.height&&visible.top>=top&&visible.top<bottom)row.newReply=false;
      }
    }
    const pending=unread.filter(row=>row.newReply);
    button.hidden=!pending.length;
    if(pending.length){
      const text=pending.length+' 条新回复';
      if(button.textContent!==text)button.textContent=text;
    }
  });
}
$('results').addEventListener('click',()=>{
  if(!who||viewingTask)return;
  const row=threadIds.map(id=>rows.get(id)).find(r=>r?.newReply&&r.inlineReply);
  const article=row?.liveText?.closest('article');
  if(article?.isConnected){
    row.newReply=false;
    article.tabIndex=-1;article.focus({preventScroll:true});article.scrollIntoView({block:'start'});
  }
  noticeEarlier();
});
function syncLatest(){
  noticeEarlier();
  $('latest').hidden=!who||$('thread').hidden||stickToEnd();
}
$('stage').addEventListener('scroll',syncLatest,{passive:true});
$('latest').addEventListener('click',()=>{
  anchorEnd();
  $('message').focus({preventScroll:true});
});
if(window.ResizeObserver)new ResizeObserver(syncLatest).observe($('thread'));

// A status transition can rebuild the short task header. Keep a selection
// inside an already visible reply even when its text spans multiple chunks.
function readingPosition(visibleRows){
  const selection=window.getSelection();
  const selected=selection&&!selection.isCollapsed&&visibleRows.find(
    r=>r.liveText?.contains(selection.anchorNode)&&r.liveText.contains(selection.focusNode));
  if(!selected&&stickToEnd())return;
  const edge=$('stage').getBoundingClientRect().top;
  const item=selected||visibleRows.find(r=>{
    if(!r.liveText?.isConnected||!r.output)return false;
    const rect=r.liveText.getBoundingClientRect();
    return rect.top<edge&&rect.bottom>edge;
  });
  if(!item)return;
  const offset=(node,end)=>{
    const range=document.createRange();
    range.selectNodeContents(item.liveText);
    range.setEnd(node,end);
    return range.toString().length;
  };
  const start=selected?offset(selection.anchorNode,selection.anchorOffset):0;
  const end=selected?offset(selection.focusNode,selection.focusOffset):0;
  const top=item.liveText.getBoundingClientRect().top,text=visibleReply(item);
  return ()=>{
    const element=item.liveText;
    if(!element?.isConnected||element.textContent!==text||Math.max(start,end)>text.length)return;
    if(selected){
      const left=replyOffset(element,start),right=replyOffset(element,end);
      if(left&&right)selection.setBaseAndExtent(...left,...right);
    }
    $('stage').scrollTop+=element.getBoundingClientRect().top-top;
  };
}
const visibleReply=row=>row.output+(row.preview||'');
function displayOutput(parent,row,placeholder=false){
  const pre=add(parent,'pre',row.parts?.[0].text||visibleReply(row)||(placeholder?(row.readComplete?'尚无已确认的输出。':'正在读取回复…'):''));
  if(row.preview&&!row.parts)pre.setAttribute('aria-busy','true');
  pre.hidden=!row.output&&!placeholder;row.liveText=pre;
  if(row.parts)row.parts[0].node=pre;
  else decorateReply(pre,row);
}
// Never advance the durable cursor for a preview. Extend one text node so a
// seal or a second preview does not disturb an existing selection.
function syncOutput(row,previous){
  const part=row.parts?.at(-1),node=part?.node??row.liveText;
  if(!node?.isConnected)return;
  const pinned=stickToEnd(),text=visibleReply(row).slice(part?.start??0);
  if(part)previous=previous.slice(part.start);
  node.hidden=false;
  const child=node.firstChild;
  if(child?.nodeType===Node.TEXT_NODE&&child.data===previous&&text.startsWith(previous)){
    if(text.length>previous.length)child.appendData(text.slice(previous.length));
  }else node.textContent=text;
  if(row.preview)node.setAttribute('aria-busy','true');else node.removeAttribute('aria-busy');
  if(pinned)anchorEnd();else syncLatest();
}
function setPreview(row,text){
  const previous=visibleReply(row);
  row.preview=text;
  syncOutput(row,previous);
}
function appendChunks(row,after,chunks,next,checkedPage=false){
  if(!Array.isArray(chunks)||chunks.length>32||!chunks.every((chunk,i)=>Number.isSafeInteger(chunk?.seq)&&
    chunk.seq>(i?chunks[i-1].seq:after)&&typeof chunk.text==='string'&&chunk.text.length<=32000)||
    next!==(chunks.at(-1)?.seq??after)||next>128)throw Error('output cursor');
  if(next!==after+chunks.length){
    // A stream may have dropped a frame. Recover from the last rendered cursor
    // via the owner-filtered page before accepting non-contiguous sequences.
    if(!checkedPage)throw Error('output gap');
    row.cursorGap=true;
  }
  row.after=next;row.moreOutput=chunks.length===32&&next<128;
  if(row.inlineReply&&routingEnabled&&chunks.length){
    row.boundaries??=[0];
    let offset=row.output.length;
    for(const chunk of chunks)row.boundaries[chunk.seq]=offset+=chunk.text.length;
  }
  const addition=chunks.map(chunk=>chunk.text).join('').slice(0,32000-row.output.length);
  if(!addition)return;
  const previous=visibleReply(row);
  row.preview='';row.output+=addition;
  if(row.chatInputs?.length&&chunks.length){
    const turns=chunks[0].turns;
    const bound=Array.isArray(turns)&&turns.length<=32&&turns.every(t=>uuid.test(t?.id)&&
      Number.isSafeInteger(t?.after)&&t.after>=0&&t.after<next)?turns:undefined;
    if(JSON.stringify(bound)!==JSON.stringify(row.wireTurns)){
      row.wireTurns=bound;
      // Only change the structure when this page proves a new boundary.
      // Subsequent chunks still extend the existing reply text node.
      if(!viewingTask)paint();
    }
  }
  syncOutput(row,previous);
}
async function readStream(session,row,job){
  const visible=()=>same(session)&&watch===job&&selected===row.id&&rows.get(row.id)===row&&
    !document.hidden&&!row.gate&&(row.inlineReply||row.revealed);
  const start=row.after;
  let endedWithProgress=false;
  try{
    const response=await fetch(tasks+'/'+row.id+'/output-stream?after='+row.after+(row.inlineReply?'&preview=1':'')+
      (row.inlineReply&&routingEnabled?'&turns=1':''),{
      signal:AbortSignal.any([session.signal,job.stop.signal,AbortSignal.timeout(17500)]),cache:'no-store',redirect:'error',
      credentials:'omit',headers:{authorization:surface.authorizationPrefix+session.key,accept:'text/event-stream'}});
    if(!visible())return;
    if(!response.ok||!response.body||!response.headers.get('content-type')?.startsWith('text/event-stream'))throw failure(response.status);
    const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
    let remainder='',received=false;
    while(visible()){
      const {done,value}=await reader.read();
      if(!visible())return;
      if(done){
        // An intermediary may return 200 and close before any complete frame.
        // Check the durable page before reconnecting, including after silent EOF.
        if(!received||remainder)row.nextWatch=Date.now()+5000;
        else endedWithProgress=row.after>start;
        return;
      }
      remainder+=value;
      if(remainder.length>262144)throw Error('output frame');
      let end;
      while((end=remainder.indexOf('\n\n'))>=0){
        const frame=remainder.slice(0,end);remainder=remainder.slice(end+2);
        const preview=/^event: preview\ndata: ([^\n]+)$/.exec(frame);
        if(preview){
          const tail=JSON.parse(preview[1]);
          if(!row.inlineReply||row.cursorGap||!row.output||tail?.after!==row.after||typeof tail.text!=='string'||
            !tail.text||!tail.text.startsWith(row.preview||'')||!tail.text.isWellFormed()||tail.text.includes('\0')||
            encoder.encode(tail.text).length>1024||encoder.encode(row.output+tail.text).length>32000)throw Error('output preview');
          setPreview(row,tail.text);received=true;
          continue;
        }
        const match=/^id: ([0-9]{1,3})\nevent: output\ndata: ([^\n]+)$/.exec(frame);
        if(!match)throw Error('output format');
        const chunks=JSON.parse(match[2]);
        const first=!received;
        appendChunks(row,row.after,chunks,Number(match[1]));
        if(chunks.length)received=true;
        // Text may arrive during a handshake. Never infer state or completion
        // from it. Coalesce one authenticated status check with the next tick.
        if(first&&received&&(job.early&&row.state!=='running'||row.phase==='awaiting-output'||row.phase==='retrying'))
          followTransition(session,row,true);
      }
    }
  }catch(e){
    if(visible()){
      if(e?.status===401)recover(session,e,'连接已失效。');
      else row.nextWatch=Date.now()+5000;
    }
  }finally{
    const check=visible();
    job.stop.abort();if(watch===job)stopWatch();
    // A closed stream can mean completion or transport loss. Only the
    // authenticated task receipt can distinguish them.
    if(check)followTransition(session,row,endedWithProgress);
  }
}
function watchOutput(session,row,approved){
  // One bounded early subscription per newly approved inline turn. This
  // overlaps process creation, without polling faster or opening history.
  const early=approved&&row.inlineReply&&!row.planPending&&!row.stopping&&
    (row.state==='queued'||row.state==='submitting')&&(!row.openedWhileStarting||watch?.id===row.id);
  if(!production||receiptFault||document.hidden||row.phase==='unconfirmed'||!window.TextDecoderStream||row.after>=128||row.nextWatch>Date.now()||
    (row.state!=='running'&&!early)||row.gate||selected!==row.id||!row.inlineReply&&!row.revealed){
    if(watch?.id===row.id)stopWatch();return false;
  }
  if(watch?.id!==row.id){
    if(early)row.openedWhileStarting=true;
    stopWatch();watch={id:row.id,early,stop:new AbortController()};
    void readStream(session,row,watch);
  }
  return true;
}
document.addEventListener('visibilitychange',()=>{
  noticeEarlier();
  if(document.hidden){stopWatch();stopEarlier();clearTimeout(ticker);ticker=undefined;}
  else if(who){lastHistory=0;clearTimeout(ticker);void schedule(who);}
});
`;
