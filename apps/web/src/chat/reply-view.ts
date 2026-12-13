/** No network, HTML parser or Markdown execution. Only reviewed, sealed
 * output may use this renderer. Approval previews never go through it. */
export const replyViewJs=String.raw`
function decorateReply(pre,row){
  if(!row.readComplete||row.state!=='succeeded'||row.preview||!row.output||row.incomplete||row.cursorGap)return;
  const text=row.output;
  const marks=replyMarks(text);
  if(!marks.length)return;
  const result=document.createDocumentFragment();
  let index=0;
  for(const m of marks){
    if(index<m.from)result.append(text.slice(index,m.from));
    const block=m.kind==='block',body=text.slice(m.start,m.end);
    const group=add(result,'span',undefined,'reply-'+m.kind);
    add(group,'span',text.slice(m.from,m.start)).hidden=true;
    if(block){
      group.dataset.language=m.language||'代码';
      if(navigator.clipboard?.writeText){
        const copy=action(group,'',async()=>{
          if(!pre.isConnected||row.liveText!==pre||row.output!==text||pre.textContent!==text)return;
          copy.disabled=true;
          let message='已复制代码';
          try{await navigator.clipboard.writeText(body);}
          catch{message='复制失败，请手动选择';}
          if(!copy.isConnected)return;
          copy.disabled=false;copy.dataset.result=message;
          $('copy-notice').textContent=message;
          clearTimeout(copy.clearResult);
          copy.clearResult=setTimeout(()=>{
            delete copy.dataset.result;
            if(copy.isConnected&&$('copy-notice').textContent===message)$('copy-notice').textContent='';
          },1800);
        });
        copy.className='copy-code icon-button';
        copy.title='复制代码';copy.setAttribute('aria-label','复制代码');
        add(copy,'span',undefined,'copy-reply');
      }
    }
    add(group,block||m.kind==='code'?'code':'strong',body);
    add(group,'span',text.slice(m.end,m.to)).hidden=true;
    index=m.to;
  }
  if(index<text.length)result.append(text.slice(index));
  if(result.textContent===text)pre.replaceChildren(result);
}
// Match DOM offsets against the full source, including formatting markers.
// Rebuilding a status header must not collapse a user's current selection.
function replyOffset(element,offset){
  const walker=document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
  while(walker.nextNode()){
    const node=walker.currentNode;
    if(offset<=node.length)return [node,offset];
    offset-=node.length;
  }
}
`;
