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
<pre id="risk-output" aria-label="工作区安全演练结果"></pre></section>`;

export const webWorkspaceRiskScript=String.raw`
function resetRisk(){
  by('risk-path').value='';by('risk-action').value='read';by('risk-output').textContent='';
}
function riskControls(ready){by('risk-run').disabled=!ready;}
by('risk-form').addEventListener('submit',event=>{
  event.preventDefault();
  const path=by('risk-path').value,action=by('risk-action').value;
  if(!path||path.length>1024||!['read','write','remove','inspect'].includes(action))return;
  return act(async run=>{
    by('risk-output').textContent='';
    const result=await request(run,'/v1/mock/workspace-risk','POST',{kind:'file',action,path});
    const labels={
      'invalid-workspace-path':'路径超出可检查范围',
      'protected-workspace-path':'命中受保护路径',
      'destructive-operation':'破坏性操作已拒绝',
      'write-disabled':'预览不执行写入',
      'canonical-path-check-required':'仅允许元数据预检；仍须核验实际路径',
    };
    if(result.executed!==false||result.mockOnly!==true||!Object.hasOwn(labels,result.reason))throw Error('risk');
    by('risk-output').textContent=labels[result.reason];
    return '模拟风险检查完成，没有访问文件。';
  });
});
`;
