/** Optional feedback on the rendered reply. The host receives only a digest and
 * the decision. A conflict requires reloading the exact reply, never auto-posting. */
export const chatReplyReviewJs=String.raw`
function validOpinion(view,row){
  return view&&row.state==='succeeded'&&!row.cursorGap&&row.output&&(!row.moreOutput)&&
    Number.isInteger(view.through)&&view.through>0&&view.through===row.after&&
    Number.isSafeInteger(view.revision)&&view.revision>=0&&digest.test(view.target)&&
    ['accepted','needs_changes','unreviewed'].includes(view.opinion);
}
function replyFeedback(parent,row){
  if(!validOpinion(row.opinion,row)||!window.crypto?.subtle)return;
  const group=add(parent,'div',undefined,'reply-review');
  group.setAttribute('role','group');group.setAttribute('aria-label','回复操作');
  const view=row.opinion;
  const draw=()=>{
    if(!group.isConnected||row.opinion!==view)return;
    group.replaceChildren();
    if(row.reviewUnknown){
      const notice=add(group,'span','评价未确认，请重新核对。','sub');
      notice.setAttribute('role','status');
      action(group,'重新核对回复',()=>{
        const inline=row.inlineReply;
        clearReply(row);row.revealed=!inline;paint();void refreshSelected();
      });
      return;
    }
    for(const [key,label] of [['accepted','认可回复'],['needs_changes','需要调整']]){
      const pressed=view.opinion===key;
      const button=action(group,'',()=>void save(pressed?'unreviewed':key,button));
      button.className='opinion '+key;
      button.setAttribute('aria-label',label);
      button.append($('feedback-icon').content.cloneNode(true));
      button.setAttribute('aria-pressed',String(pressed));
      button.title=pressed?'撤销这条评价':label+' · 只记录评价，不会启动任务';
      button.disabled=!!row.reviewBusy;
    }
    if(row.inlineReply&&row.readComplete&&!row.incomplete){
      const quote=action(group,'',()=>quoteReply(row));
      quote.className='quote-reply';quote.title='引用回复到草稿';
      quote.setAttribute('aria-label','引用回复');quote.setAttribute('aria-controls','chat-message');
      quote.append($('quote-icon').content.cloneNode(true));
    }
    const message=row.reviewBusy?'正在保存…':view.opinion==='accepted'?'已记录你的认可':view.opinion==='needs_changes'?
      '已标记，未重新执行':'';
    const note=add(group,'span',message,'sub');
    note.setAttribute('role','status');
    if(navigator.clipboard?.writeText){
      const copy=action(group,'',async()=>{
        if(!copy.isConnected||selected!==row.id||!row.output||!visibleWholeReply(row))return;
        copy.disabled=true;
        try{
          await navigator.clipboard.writeText(row.output);
          note.textContent='已复制回复';
        }catch{note.textContent='未能复制，请手动选择文字。';}
        finally{copy.disabled=false;}
      });
      copy.className='copy-reply';
      copy.setAttribute('aria-label','复制回复');copy.title='复制回复';
    }
  };
  const save=async(opinion,button)=>{
    const session=who,text=row.output;
    const current=()=>same(session)&&selected===row.id&&rows.get(row.id)===row&&row.opinion===view&&row.output===text;
    if(!current()||!validOpinion(view,row)||row.reviewBusy)return;
    const index=button===group.firstElementChild?0:1;
    const marker={};row.reviewBusy=marker;draw();
    try{
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
      if(!current())return;
      if(!visibleWholeReply(row))throw Error();
      const textDigest=Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
      const result=await request(session,tasks+'/'+row.id+'/reply-review',{...view,opinion,textDigest});
      if(!current())return;
      const next=result.review;
      if(!validOpinion(next,row)||next.target!==view.target||next.revision!==view.revision+1||next.opinion!==opinion)throw Error();
      row.opinion=next;
    }catch(e){
      if(!current())return;
      if(e?.status===401){recover(session,e,'连接已失效。');return;}
      row.reviewUnknown=true;
    }finally{
      if(same(session)&&selected===row.id&&rows.get(row.id)===row&&row.reviewBusy===marker){
        row.reviewBusy=false;
        const focus=document.activeElement===document.body;
        if(row.opinion===view)draw();else paint();
        if(focus&&row.liveText?.isConnected){
          const buttons=row.liveText.parentElement.querySelectorAll('.reply-review button');
          (buttons[index]??buttons[0])?.focus({preventScroll:true});
        }
      }
    }
  };
  draw();
}
`;
