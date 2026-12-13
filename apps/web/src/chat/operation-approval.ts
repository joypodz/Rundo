/** Fetch a short-lived, owner-only preview on demand. Keep operation details
 * out of the timeline, task cache, drafts, browser storage and channel replies. */
export const operationApprovalJs=String.raw`
const operationDialog=$('operation'),operationPreview=$('operation-preview'),operationButtons=$('operation-actions');
let operationView;
function clearOperation(){
  if(operationView)clearTimeout(operationView.timer);
  operationView=undefined;operationPreview.replaceChildren();operationButtons.replaceChildren();
}
operationDialog.addEventListener('close',()=>{if(!operationDialog.open)clearOperation();});
$('operation-close').addEventListener('click',()=>operationDialog.close());
window.addEventListener('pagehide',()=>{if(operationDialog.open)operationDialog.close();clearOperation();});
function operationAction(parent,id){
  const link=action(parent,'查看待审批操作',event=>{
    if(!event.isTrusted||!link.isConnected||receiptFault||!who)return;
    closeActivity();closeCapsules();void inspectOperation(who,id);
  });
  link.className='review-link';
}
async function inspectOperation(session,id){
  if(operationDialog.open)return;
  const path=tasks+'/'+id+'/operation-approval',view={};
  const current=()=>operationView===view&&operationDialog.open&&same(session);
  clearOperation();operationView=view;
  $('operation-status').textContent='正在核对操作…';operationDialog.showModal();
  try{
    const {ticket}=await request(session,path);
    if(!current())return;
    if(!ticket||!uuid.test(ticket.id)||!Number.isSafeInteger(ticket.expiresAt)||ticket.expiresAt<=Date.now()||
       typeof ticket.command!=='string'||ticket.command.length>2048||!ticket.command.trim()||
       typeof ticket.workspace!=='string'||ticket.network&&typeof ticket.network!=='string')throw Error();
    const row=rows.get(id);
    add(operationPreview,'p',[row?.workerDisplay?.name||'Codex',ticket.workspace,'任务 '+id.slice(0,8)].join(' · '),'sub');
    if(row?.text)add(operationPreview,'p',workLabel(row));
    add(operationPreview,'p','允许这条命令在当前项目目录运行一次？');
    const preview=add(operationPreview,'pre',ticket.command);
    preview.dir='ltr';
    if(ticket.network)add(operationPreview,'p','请求访问 '+ticket.network);
    add(operationPreview,'p','命令可能超出工作区访问文件或网络。仅在确认来源和影响后允许。','warning');
    $('operation-status').textContent='仅本次有效。关闭后仍可在到期前处理。';
    const expire=()=>{
      if(!current())return;
      operationPreview.replaceChildren();operationButtons.replaceChildren();$('operation-status').textContent='申请已过期，操作未获批准。';
    };
    view.timer=setTimeout(expire,Math.max(0,Math.min(45000,ticket.expiresAt-Date.now())));
    for(const [decision,title] of [['reject','拒绝'],['approve','仅允许这一次']]){
      const button=action(operationButtons,title,async event=>{
        if(!event.isTrusted||!button.isConnected||!current()||receiptFault||document.hidden||view.busy||
          preview.textContent!==ticket.command||Date.now()>=ticket.expiresAt)return;
        view.busy=true;clearTimeout(view.timer);
        for(const node of operationButtons.children)node.disabled=true;
        try{
          const response=await request(session,path,{id:ticket.id,decision});
          if(!current())return;
          if(!response?.accepted)throw Error();
          if(row)row.operationPending=false;
          operationDialog.close();clearOperation();paint();
          showStatus(decision==='approve'?'已提交本次许可。':'已拒绝这次操作。',{kind:'local'});
        }catch(e){
          if(!current())return;
          operationPreview.replaceChildren();operationButtons.replaceChildren();
          $('operation-status').textContent='申请已变化或未收到确认。不会自动重试。';
          if(e?.status===401)recover(session,e,'登录状态已失效。');
        }
      });
      if(decision==='approve')button.className='primary';
    }
  }catch(e){
    if(!current())return;
    $('operation-status').textContent='没有可核对的操作，可能已结束。';
    if(e?.status===401)recover(session,e,'登录状态已失效。');
  }
}
`;
