import {Hono} from 'hono';
import {assessMockWorkspaceRisk} from '@rundo/protocol';

export function mockWorkspaceRisk(){
  const routes=new Hono();
  routes.post('/v1/mock/workspace-risk',async c=>{
    try{return c.json(assessMockWorkspaceRisk(await c.req.json()));}
    catch{return c.json({error:'工作区演练请求格式无效'},400);}
  });
  return routes;
}

export const webWorkspaceRiskHtml=`
<section aria-labelledby="risk-heading"><h2 id="risk-heading">工作区安全演练</h2>
<p>只判断模拟动作的风险，不打开文件、不执行命令，也不发放权限。</p>
<form id="risk-form" autocomplete="off">
<label for="risk-path">相对路径示例</label><input id="risk-path" required maxlength="1024" placeholder="src/example.txt">
<label for="risk-action">模拟操作</label>
<select id="risk-action"><option value="read">读取</option><option value="write">写入</option>
<option value="remove">删除</option><option value="inspect">查看元数据</option></select>
<button id="risk-run" type="submit" disabled>检查风险</button></form>
<pre id="risk-output" aria-label="工作区安全演练结果"></pre>
<p>本机 SQLite 可保存当前任务的模拟审查记录。确认知悉不会授予执行权限。</p>
<button id="risk-review-open" disabled>为当前任务记录此次风险</button>
<button id="risk-review-list" disabled>读取当前任务审查记录</button>
<ul id="risk-review-items"></ul></section>`;

export const webWorkspaceRiskScript=String.raw`
let riskDetails,riskDraft,riskReviewIds=new Set();
const riskLabels={
  'invalid-workspace-path':'路径超出可检查范围',
  'protected-workspace-path':'命中受保护路径',
  'destructive-operation':'破坏性操作已拒绝',
  'write-disabled':'预览不执行写入',
  'canonical-path-check-required':'仅允许元数据预检；仍须核验实际路径',
  'privilege-escalation':'权限升级已拒绝',
  'shell-disabled':'Shell 操作已拒绝',
  'process-execution-disabled':'进程执行已禁用',
  'download-and-execute':'下载后执行已拒绝',
};
const riskReviewPath=id=>'/v1/tasks/'+id+'/risk-reviews';
function resetRisk(){
  riskDetails=riskDraft=undefined;riskReviewIds=new Set();
  by('risk-path').value='';by('risk-action').value='read';by('risk-output').textContent='';
  by('risk-review-items').textContent='';
}
function riskControls(ready){
  const id=chosenTask();
  by('risk-run').disabled=!ready;by('risk-review-list').disabled=!(ready&&id);
  by('risk-review-open').disabled=!(ready&&id&&riskDetails?.taskId===id);
}
by('risk-form').addEventListener('submit',event=>{
  event.preventDefault();
  const path=by('risk-path').value,action=by('risk-action').value;
  if(!path||path.length>1024||!['read','write','remove','inspect'].includes(action))return;
  return act(async run=>{
    by('risk-output').textContent='';
    const result=await request(run,'/v1/mock/workspace-risk','POST',{kind:'file',action,path});
    if(result.executed!==false||result.mockOnly!==true||!Object.hasOwn(riskLabels,result.reason))throw Error('risk');
    riskDetails=result.requiresReview===true?{taskId:chosenTask(),action:{kind:'file',action,path}}:undefined;
    by('risk-output').textContent=riskLabels[result.reason];
    return '模拟风险检查完成，没有访问文件。';
  });
});

async function listRiskReviews(run,id){
  const {reviews}=await request(run,riskReviewPath(id));
  if(!Array.isArray(reviews)||reviews.length>16)throw Error('risk reviews');
  const list=by('risk-review-items');list.textContent='';riskReviewIds=new Set();
  for(const row of reviews){
    if(!row||!uuid.test(row.id)||row.taskId!==id||!digest.test(row.digest)||row.executionAuthorized!==false||
      row.mockOnly!==true||!Object.hasOwn(riskLabels,row.reason)||
      !['pending','acknowledged','rejected','expired'].includes(row.state))throw Error('risk review');
    riskReviewIds.add(row.id);
    const item=document.createElement('li');item.textContent=riskLabels[row.reason]+' · '+row.state+' ';
    if(row.state==='pending')for(const [decision,label] of [['acknowledged','确认已知悉'],['rejected','驳回此记录']]){
      const button=document.createElement('button');button.type='button';button.textContent=label;
      button.addEventListener('click',()=>{
        if(chosenTask()!==id||!riskReviewIds.has(row.id))return;
        return act(async current=>{
          const result=await request(current,riskReviewPath(id)+'/'+row.id+'/decision','POST',{digest:row.digest,decision});
          if(result.review?.executionAuthorized!==false)throw Error('risk review');
          await listRiskReviews(current,id);
          return '审查结果已记录，没有授予执行权限。';
        });
      });
      item.append(button);
    }
    list.append(item);
  }
}
by('risk-review-list').addEventListener('click',()=>{
  const id=chosenTask();if(!id)return;
  return act(async run=>{await listRiskReviews(run,id);return '已读取当前任务的模拟审查记录。';});
});
by('risk-review-open').addEventListener('click',()=>{
  const id=chosenTask(),action=riskDetails?.action;
  if(!id||riskDetails?.taskId!==id||!action||action.path!==by('risk-path').value||action.action!==by('risk-action').value)return;
  return act(async run=>{
    const fingerprint=JSON.stringify([id,action]);
    if(riskDraft?.fingerprint!==fingerprint)riskDraft={fingerprint,requestId:crypto.randomUUID()};
    const {review}=await request(run,riskReviewPath(id),'POST',{requestId:riskDraft.requestId,action});
    if(review?.executionAuthorized!==false)throw Error('risk review');
    riskDetails=undefined;riskDraft=undefined;
    await listRiskReviews(run,id);
    return '已记录模拟审查，未执行此动作。';
  });
});
`;
