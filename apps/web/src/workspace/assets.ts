import {agentReviewJs} from '../chat/agents.ts';
import {activityLabelsJs} from '../runtime/activity-labels.ts';
import {mountFallbackLaunchJs} from './fallback-launch.ts';
import {mountPrivateSlackReviewsJs} from './private-slack-review.ts';
import {mountImAssociationJs} from './im-association.ts';
import {mountAcpRetryReviewJs} from '../runtime/acp-retry-review.ts';
import {openManualHandoffJs} from '../runtime/manual-handoff.ts';
import {mountRollbackReviewJs} from '../runtime/rollback-review.ts';
import {acpSelectionReviewJs} from '../chat/browser-sources.ts';
export {agentChatHtml,agentChatCss,agentChatScript,runtimeChatSurface,type ChatSurface} from '../chat/assets.ts';

export const runtimeHtml=`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rundo 本机任务</title><link rel="stylesheet" href="/assets/workspace.css"><script type="module" src="/assets/workspace.js"></script>
</head><body><main><header><p class="brand">RUNDO</p><h1>本机任务</h1>
<p>查看任务状态、批准在已登记工作区内执行的操作，或发出取消请求。</p><p><a href="/chat">打开 Agent 聊天</a></p></header>
<form id="connect"><label>本机运行令牌<input id="token" type="password" autocomplete="off" minlength="64" maxlength="64" required></label>
<button>连接</button></form>
<p id="status" role="status" aria-live="polite">未连接</p>
<button type="button" id="feishu-result-file" hidden>下载飞书任务的已保留输出（TXT）</button><span id="feishu-result-note" aria-live="polite"></span>
<p id="execution-notice" role="status" aria-live="polite" hidden></p>
<button type="button" id="preferences-open" hidden>工作台设置</button>
<dialog id="preferences-dialog" aria-labelledby="preferences-title"><h2 id="preferences-title">工作台设置</h2>
<p>Agent 安装路径和 IM 密钥由管理员配置。这里可以暂停新任务、控制已登记渠道的接单，或管理设备租约。</p>
<details id="settings-agent"><summary>Agent 接入</summary><p id="settings-agent-status"></p>
<section id="agent-readiness" hidden><p>检查运行端登记的本机 Agent。不会登录、创建会话或发送任务。</p>
<button type="button" id="agent-readiness-check">检查连接和认证</button>
<p id="agent-readiness-result" role="status"></p></section>
<div id="agent-controls" hidden><label><input type="checkbox" id="pause-agent-starts">暂停启动新的 Agent 任务</label>
<p>已运行的任务继续处理。重新启用后，已经审批的待执行任务可以启动。</p></div></details>
<details id="settings-session" open><summary>主会话编排</summary>
<label>新任务默认模式<select id="preferences-mode"><option value="direct">单兵直连</option><option value="orchestrate">智能分派</option></select></label>
<label>默认工作台视图<select id="preferences-pane"><option value="session">会话与终端</option><option value="artifacts">产物与变更</option><option value="browser">云浏览器</option></select></label>
<div id="memory-settings" hidden><h3>首轮规则</h3>
<p>新 Web 任务会在审批前冻结规则。仅在首轮指令中使用，不写入项目文件。</p>
<label>规则范围<select id="memory-scope">
<option value="workspace">当前项目</option><option value="global">我的全局规则</option></select></label>
<ul id="memory-rules"></ul><label>新规则<textarea id="memory-text" maxlength="512" rows="2"></textarea></label>
<button id="memory-add" type="button">添加规则</button><p id="memory-feedback" role="status"></p></div>
</details>
<details id="settings-connections"><summary>端云设备与 IM</summary><p id="settings-connection-status"></p>
<div id="im-operator-controls" hidden><p>暂停接单期间收到的请求不会保存或补发。</p>
<div id="im-pause-list"></div></div>
<div id="device-management" hidden><h3>设备租约</h3>
<form id="device-pair-form"><label>设备上的六位配对码
<input id="device-pair-code" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="off"></label>
<button id="device-pair-inspect" type="submit">核对设备</button></form>
<section id="device-pair-review" hidden aria-label="确认设备配对">
<p>请将设备名和指纹与当前设备上的显示逐字核对。</p>
<p id="device-pair-identity"></p><button id="device-pair-confirm" type="button">确认配对</button>
</section>
<p id="device-pair-status" role="status"></p>
<ul id="device-leases" aria-label="当前设备租约"></ul>
<p id="device-task-feedback" role="status" aria-live="polite"></p>
<form id="device-lease-form"><label>设备标识<input id="device-node-id" required maxlength="96" autocomplete="off"></label>
<button id="device-issue" type="submit">签发短期租约</button></form>
<section id="device-grant" hidden aria-label="仅显示一次的设备租约">
<p>只交给要连接的设备。关闭此区域后不再显示令牌；不要发送到群聊。</p>
<pre id="device-grant-value" tabindex="0"></pre><button id="device-grant-clear" type="button">清除显示</button></section>
<p id="device-feedback" role="status"></p></div></details>
<details id="settings-safety"><summary>安全护栏</summary>
<p>本机追加轮数只限制 Rundo 发给同一 Worker 的后续提示，不限制 Agent 内部工具或费用。若管理员已设置，具体上限显示在「会话与终端」。</p>
<p id="settings-read-status"></p><button type="button" id="preferences-spend">设置 Agent 上报费用阈值</button></details>
<div id="runtime-control-save" hidden><button id="apply-operator-controls" type="button">应用 Agent 和 IM 设置</button>
<p id="operator-control-feedback" role="status"></p></div>
<p id="preferences-status" role="status" aria-live="polite"></p><form method="dialog"><button>关闭</button></form></dialog>
<div id="pulse" hidden><span id="pulse-status" role="status">设备尚未上报</span> <button type="button" id="spend-settings">费用阈值</button></div>
<dialog id="spend-dialog" aria-labelledby="spend-title"><h2 id="spend-title">Agent 上报费用阈值</h2>
<p>按 UTC 日计算。达到阈值后暂停新的任务启动；不会停止运行中的任务，也不限制未上报或延迟上报的费用。这不是账单限额。</p>
<form id="spend-form"><label>每日金额（美元，留空为不限制）<input id="spend-value" type="text" inputmode="decimal" maxlength="10" autocomplete="off"></label>
<button id="spend-save" type="submit">保存阈值</button></form>
<p role="status" id="spend-feedback"></p><form method="dialog"><button>关闭</button></form></dialog>
<div class="layout"><aside id="inbox" hidden><h2>任务收件箱</h2><section id="feishu-review" hidden aria-labelledby="feishu-review-heading"><h3 id="feishu-review-heading">待核对的飞书补充</h3>
<p>这些消息未加入 Agent 会话。标记已阅只会将消息移出此列表，不会执行补充或更改任务。</p>
<p id="feishu-review-status" role="status"></p><ul id="feishu-review-list"></ul></section>
<section id="private-slack-review" hidden aria-labelledby="private-slack-heading"><h3 id="private-slack-heading">Slack 私有规则审核</h3>
<p>请在此核对 Slack 原文和将发送给本机 Agent 的完整首轮提示。此处的内容和决定不会发回 Slack。</p>
<p id="private-slack-status" role="status"></p><ul id="private-slack-list"></ul>
<div id="private-slack-detail" hidden></div></section><div id="inbox-lanes"></div></aside><div class="workspace">
<form id="submit" hidden><label>任务内容<textarea id="prompt" required maxlength="12000" rows="5"></textarea></label>
<div id="capsule-controls" hidden><button id="capsule-open" type="button">＠ 添加参考资料</button>
<span id="capsule-selection" aria-live="polite"></span>
<fieldset id="capsule-chooser" hidden><legend>选择要随任务送给 Agent 的只读快照</legend><div id="capsule-items"></div>
<div id="capsule-file" hidden><label>或附加已登记工作区内的文件（最多 4 KiB）
<input id="capsule-path" maxlength="512" placeholder="reports/notes.md"></label>
<button type="button" id="capsule-add-file">将此文件作为只读快照添加</button></div>
<button id="capsule-close" type="button">关闭</button></fieldset></div>
<label>执行模式<select id="task-mode"><option value="direct">单兵直连</option><option id="orchestrate-option" value="orchestrate" disabled>智能分派</option></select></label>
<button id="submit-button">提交任务</button></form>
<section id="task" hidden><div class="task-grid"><div class="task-main"><h2>当前任务</h2><p id="phase"></p><button type="button" id="handoff-start" hidden>发起 Agent 接班</button><button type="button" id="handoff-next" hidden>查看接班任务</button><section id="acp-retry-review" hidden></section><pre id="execution-summary" hidden aria-label="扩展执行回执"></pre><pre id="external-request" hidden></pre>
<section id="im-association-preview" aria-label="跨渠道任务核对" hidden></section>
<section id="prompt-review" hidden aria-labelledby="prompt-review-title">
<h3 id="prompt-review-title">批准前核对送给 Agent 的内容</h3>
<p>以下为任务提交时保存的指令和附加资料，批准不会额外授予文件读取权限。</p>
<pre id="prompt-review-text" tabindex="0" aria-label="待审批任务内容"></pre><p id="agent-target-review" hidden></p><p id="acp-selection-review" hidden></p><pre id="handoff-context" hidden aria-label="待发送的接班参考"></pre></section>
<button type="button" id="send-approval-notice" hidden>通知原渠道到工作台查看审批</button><p id="approval-notice-receipt" hidden></p>
<button type="button" id="send-status" hidden>仅向原渠道会话发送任务状态</button><p id="send-status-receipt" hidden></p>
<div class="actions"><button id="start" type="button">批准执行</button><button id="cancel" type="button">请求取消</button></div>
<section id="fallback-launch" hidden aria-label="一次性备用接班授权"></section>
<div id="rollback-review" hidden></div><p id="read-path" hidden></p><div class="actions" id="read-actions" hidden>
<button id="read-approve" type="button">仅允许这一次读取</button><button id="read-reject" type="button">拒绝读取</button></div>
<section id="plan" hidden><h3>计划确认卡</h3><p id="plan-state"></p>
<div id="plan-steps"></div><div id="plan-actions" class="actions">
<button id="plan-add" type="button">添加步骤</button>
<button id="plan-save" type="button">保存计划</button>
<button id="plan-confirm" type="button">确认选中步骤</button>
</div><button id="plan-scope-assess" type="button" hidden>标记范围已扩大（仅供复核）</button>
<p id="plan-scope-state" hidden></p></section>
<button type="button" id="worker-details-open">查看 Worker 详情</button>
<section id="timeline-panel" hidden><h3>任务时间线</h3><div id="timeline-list"></div></section>
</div><section id="canvas" aria-label="工作台">
<h3>工作台</h3><div id="canvas-tabs" role="tablist" aria-label="工作台视图">
<button type="button" id="canvas-tab-session" role="tab" aria-controls="canvas-session">会话与终端</button>
<button type="button" id="canvas-tab-artifacts" hidden role="tab" aria-controls="canvas-artifacts">产物与变更</button>
<button type="button" id="canvas-tab-browser" role="tab" aria-controls="canvas-browser">云浏览器</button>
</div><div id="canvas-session" role="tabpanel" aria-labelledby="canvas-tab-session">
<h4>当前会话树</h4><div id="tree"></div>
<p id="followup-cap" hidden></p>
<form id="followup" hidden><label>后续消息<textarea id="followup-text" maxlength="3000" rows="3" required></textarea></label>
<label>发送方式<select id="followup-mode"><option value="queue">在本轮结束后追加</option><option value="steer">中止本轮并转向</option></select></label>
<button id="followup-submit">提交后续审批</button></form>
<h3>后续审批</h3><div id="followup-list"></div>
<details id="worker-evidence"><summary>Worker 详情</summary>
<h4>当前会话输出</h4><pre id="output" aria-live="polite"></pre>
<details id="tool-summary" hidden><summary>Agent 报告的操作</summary><ul></ul></details></details></div>
<div id="canvas-artifacts" role="tabpanel" aria-labelledby="canvas-tab-artifacts" hidden>
<section id="artifacts" hidden><h4>产物预览</h4>
<form id="artifact-import"><label>已登记工作区内的文本文件<input id="artifact-path" maxlength="512" placeholder="reports/summary.md" required></label>
<button id="artifact-submit" type="submit">导入只读副本</button></form>
<div id="artifact-list"></div><h4 id="artifact-label" hidden></h4><pre id="artifact-preview" hidden></pre>
<div id="artifact-notes" hidden><h4>仅自己可见的批注</h4>
<p>选择报告原文，再点击“引用所选文字”。批注默认只保存在 Rundo。运行中可选送审，批准后才发送给当前 Agent。</p>
<button type="button" id="note-capture">引用所选文字</button>
<form id="note-form" hidden><blockquote id="note-quote"></blockquote>
<label>批注<textarea id="note-comment" required maxlength="2000" rows="3"></textarea></label>
<button id="note-save" type="submit">保存批注</button></form><ol id="note-list"></ol></div>
<section id="diff-review" hidden><h4>局部变更审批</h4>
<p id="diff-path"></p><p>选择同一文件的基准快照，再选择变更块。接受后只保存新快照，不修改工作区文件。</p>
<label>基准快照<select id="diff-base"></select></label>
<div id="diff-hunks"></div>
<button type="button" id="diff-preview-button">预览所选变更</button>
<button type="button" id="diff-accept" disabled>接受所选变更并保存快照</button>
<pre id="diff-result" hidden></pre><div id="diff-saved"></div>
<details id="diff-memory" hidden><summary>不应用此 Diff，保存纠正规则</summary>
<p>只保存你写的规则，用于此工作区未来的新 Web 任务。不会保存代码或把规则发送到当前会话。</p>
<form id="diff-memory-form"><label>纠正规则<textarea id="diff-memory-text" maxlength="512" rows="3" required></textarea></label>
<button id="diff-memory-save" type="submit">保存为工作区规则</button></form><p id="diff-memory-result" role="status"></p></details></section>
</section></div>
<div id="canvas-browser" role="tabpanel" aria-labelledby="canvas-tab-browser" hidden><p>此运行端尚未连接可接管的云浏览器。</p></div>
</section></div></section></div></div></main></body></html>`;

export const runtimeCss=`#private-slack-detail pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:18rem;overflow:auto}
*{box-sizing:border-box}body{margin:0;background:#f6f7f8;color:#1b2430;font:16px/1.55 system-ui,sans-serif}
main{max-width:1450px;margin:auto;padding:32px 20px}#pulse{min-height:32px;padding:4px 10px;border-radius:8px;background:#edf2f6}
.layout{display:grid;grid-template-columns:minmax(175px,27%) minmax(0,1fr);gap:20px;align-items:start}
.task-grid{display:grid;grid-template-columns:minmax(0,35fr) minmax(0,65fr);gap:14px;align-items:start}.task-main{min-width:0}
#canvas{min-width:0;margin:0}#canvas-tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:16px}#canvas-tabs button[aria-selected=false]{background:#edf2f6;color:#18354f}
#canvas [role=tabpanel]>p{overflow-wrap:anywhere}#canvas #tree ol{list-style:none;margin:8px 0;min-width:0;padding-left:12px;border-left:1px solid #abb8c7}
#canvas #tree li{padding:5px 0;overflow-wrap:anywhere}#canvas #tree li[aria-current=true]{color:#143e62;font-weight:700}
@media(max-width:1000px){.task-grid{grid-template-columns:1fr}}
.layout:has(#inbox[hidden]){grid-template-columns:1fr}.workspace{min-width:0}aside{margin-top:16px;background:white;border:1px solid #dde3ea;border-radius:12px;padding:16px}
aside h3{font-size:.95rem;margin:14px 0 6px}aside button{display:block;width:100%;text-align:left;margin:6px 0}section#plan label{overflow-wrap:anywhere}#plan-steps input{width:auto;display:inline;margin:0 8px 0 0}section#plan{background:#f7faff}aside [data-lane=attention]{border-left:3px solid #a62038;padding-left:10px}
@media(max-width:680px){.layout{grid-template-columns:1fr}aside{margin-bottom:0}}h1,h2,h3,p{margin:0 0 12px}.brand{letter-spacing:.15em;color:#435569;font-size:.85rem;font-weight:700}
section,form{background:white;margin:16px 0;padding:16px;border:1px solid #dde3ea;border-radius:12px}label{display:block}
input[type=checkbox]{display:inline;width:auto;margin:0 5px 0 0}input,textarea,select{display:block;width:100%;font:inherit;padding:8px;margin:8px 0 12px;border:1px solid #abb8c7;border-radius:6px}
button{font:inherit;padding:6px 12px;background:#193750;color:white;border:1px solid transparent;border-radius:6px;cursor:pointer}
button:disabled{opacity:.45;cursor:not-allowed}.actions{display:flex;gap:8px;margin-bottom:14px}.actions[hidden]{display:none}
#feishu-review-list{padding-inline-start:1.25rem}#feishu-review-list p{white-space:pre-wrap;overflow-wrap:anywhere}#feishu-review-list button{margin:0 .4rem .5rem 0}
#prompt-review-text{max-block-size:16rem;overflow:auto}pre{white-space:pre-wrap;overflow-wrap:anywhere;min-height:50px;background:#eef1f5;padding:12px;border-radius:6px}#diff-hunks input{display:inline;width:auto;margin-right:8px}#read-path{overflow-wrap:anywhere}#tree button,#followup-list button{margin-right:8px}#followup-list p,#artifact-notes blockquote,#artifact-notes li{white-space:pre-wrap;overflow-wrap:anywhere}`;

// Reading or dismissing never forwards a message. A separate explicit owner review can authorize one live turn.
export const mountFeishuReviewsJs=String.raw`function mountFeishuReviews(section,list,status,request,choose,button){
  let alive=true,reading=false,writing=false,serial=0,revision='';
  const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  function announce(message){if(status.textContent!==message)status.textContent=message;}
  function draw(items){
    const key=JSON.stringify(items);if(key===revision)return;
    revision=key;list.replaceChildren();
    for(const {id,taskId,text,canForward,forwardState} of items){
      const row=document.createElement('li'),detail=document.createElement('details');
      const label=document.createElement('summary'),body=document.createElement('p');
      label.textContent='任务 '+taskId.slice(0,8)+' · 查看补充';
      body.textContent=text;detail.append(label,body);
      // Bind to the receipt, never the task currently selected in the workspace.
      const active=()=>alive&&list.contains(row);
      const dismiss=button('标记已阅',async()=>{
        if(!active()||writing)return;
        writing=true;reading=false;++serial;
        for(const action of list.querySelectorAll('[data-dismiss]'))action.disabled=true;
        announce('正在标记已阅…');
        try{
          const result=await request('/v1/runtime/tasks/'+taskId+'/feishu-followup-reviews/'+id+'/dismiss',{});
          if(!alive)return;
          if(result?.dismissed!==true)throw Error();
          row.remove();announce('已标记为已阅。');
        }catch{if(alive)announce('未确认标记结果，将重新核对列表，不会自动重试标记。');}
        finally{if(alive){writing=false;revision='';void refresh();}}
      });
      dismiss.dataset.dismiss='';
      const labels={authorized:'已单独授权，尚未收到插入回执',expired:'本次授权已过期或失效',inserted:'原 Agent 已确认插入这条补充',uncertain:'插入结果未确认，不会自动重发',claimed:'正在核实发送结果',unavailable:'原会话不再可用'};
      if(Object.hasOwn(labels,forwardState)){const state=document.createElement('p');state.textContent=labels[forwardState];detail.append(state);}
      if(canForward===true){
        const pane=document.createElement('div'),receipt=document.createElement('p');
        const path='/v1/runtime/tasks/'+taskId+'/feishu-followup-reviews/'+id+'/turn';
        let generation=0;
        function inspect(mode){return async()=>{
          if(!active()||writing)return;
          const n=++generation;pane.replaceChildren();receipt.textContent='正在核对此次会话，只预览不发送。';
          try{
            const t=await request(path+'/preview',{mode});
            if(!active()||n!==generation)return;
            if(t?.id!==id||t.taskId!==taskId||t.text!==text||t.mode!==mode||typeof t.digest!=='string'||!/^[0-9a-f]{64}$/.test(t.digest)||
              typeof t.runId!=='string'||!uuid.test(t.runId)||typeof t.workspace!=='string'||!Number.isSafeInteger(t.expiresAt)||Date.now()>=t.expiresAt)throw Error();
            const exact=document.createElement('pre');exact.textContent=t.text;
            receipt.textContent='工作区 '+t.workspace+' · 会话 '+t.runId.slice(0,8)+' · '+(mode==='queue'?'等待本轮正常结束':'安全时请求中断本轮，再发送')+'。仅以下原文，确认后不自动重试。';
            const confirm=button('确认发送这条原文一次',async()=>{
              if(!active()||n!==generation||writing||Date.now()>=t.expiresAt){pane.replaceChildren();receipt.textContent='预览失效，请重新核对。';return;}
              ++generation;writing=true;++serial;reading=false;pane.replaceChildren();receipt.textContent='正在确认授权…';
              try{const result=await request(path+'/confirm',{action:'send-reviewed-feishu-turn-once',digest:t.digest});
                if(active()){if(result?.authorized!==true||result.digest!==t.digest)throw Error();
                  announce('已授权一次，不代表 Agent 已收到。不会自动重发。');}}
              catch{if(active())announce('授权结果未确认，不会自动重发。');}
              finally{if(alive){writing=false;revision='';void refresh();}}
            });
            pane.append(exact,confirm);
          }catch{if(active()&&n===generation)receipt.textContent='无法核实原会话，未发送。';}
        };}
        detail.append(button('预览：下轮补充',inspect('queue')),button('预览：插话纠偏',inspect('steer')),receipt,pane);
      }
      row.append(detail,button('查看原任务',()=>{if(active())choose(taskId);}),dismiss);
      list.append(row);
    }
  }
  async function refresh(){
    if(!alive||reading||writing)return;
    reading=true;const mine=++serial;
    try{
      const data=await request('/v1/runtime/tasks/feishu-followup-reviews');
      if(!alive||mine!==serial)return;
      if(!Array.isArray(data?.items)||data.items.length>50||!data.items.every(x=>x&&typeof x.id==='string'&&uuid.test(x.id)&&
        typeof x.taskId==='string'&&uuid.test(x.taskId)&&typeof x.text==='string'&&x.text.length<=3000))throw Error();
      draw(data.items);section.hidden=false;
      announce(data.items.length?'当前显示 '+data.items.length+' 条待核对消息':'暂无待核对的补充。');
    }catch{
      if(alive&&mine===serial){revision='';list.replaceChildren();section.hidden=false;announce('暂时无法读取飞书补充，将自动重试。');}
    }finally{if(mine===serial)reading=false;}
  }
  return {refresh,close(){alive=false;++serial;section.hidden=true;list.replaceChildren();status.textContent='';}};
}`;

// A browser session keeps its token only in memory and renders provider text via textContent.
export const runtimeJs=`const agentReview=(${agentReviewJs});\nconst mountFallbackLaunch=(${mountFallbackLaunchJs});\nconst mountPrivateSlackReviews=(${mountPrivateSlackReviewsJs});\nconst mountImAssociation=(${mountImAssociationJs});\nconst mountAcpRetryReview=(${mountAcpRetryReviewJs});\nconst acpSelectionReview=(${acpSelectionReviewJs});\nconst mountFeishuReviews=(${mountFeishuReviewsJs});\nconst mountRollbackReview=(${mountRollbackReviewJs});\nconst openManualHandoff=(${openManualHandoffJs});\n`+String.raw`
const find=id=>document.getElementById(id);
const auth='Bearer rundo-owner-';
const status=find('status'),phase=find('phase'),output=find('output'),readPath=find('read-path');
const submit=find('submit'),taskSection=find('task'),approve=find('start'),cancel=find('cancel'),readActions=find('read-actions');
const followForm=find('followup'),followList=find('followup-list'),tree=find('tree');
let remoteReceipt,receiptBusy=false,approvalNotice,noticeBusy=false;
let token='',taskId='',task,currentRead,cursor=0,cycle=0,timer,draft,submitting=false,followSubmitting=false,followDraft;
let features={orchestration:false,followups:false},followups=[],followLimit,nodes=[],treeRevision='',followRevision='';
let feishuReviews,privateSlackReviews,inboxConnection=0,inboxTimer,inboxRevision='',reportedLimitReached=false;
let plan=null,planSteps=[],planDirty=false,planKey='',planBusy=false;
let rollbackTask='',retryTask='',syncRetry,fallbackUi,fallbackTask='';
let artifactItems=[],artifactKey='',artifactPending=false,selectedArtifact=null,artifactView=0;
let notes=[],noteSelection=null,noteDraft=null,notePending=false,notesKey='';
function clearNotes(){
  notes=[];noteSelection=noteDraft=null;
  find('note-form').hidden=true;find('note-comment').value='';find('note-quote').textContent='';
}
let spendConfig=null,spendBusy=false,spendEpoch=0;
let deviceEpoch=0,deviceRead=0,deviceTaskRead=0,deviceBusy=false;
let pairSerial=0,pairDraft;
let liveControls,controlBusy=false,controlOp=0,agentReadSerial=0;
let canvasPane='session',ownerPreferences=null,preferencesEpoch=0,preferencesBusy=false,memoryRead=0;
let capsuleItems=[],capsuleIntent=0,capsuleTyped=null;
let timelineItems=[],toolSummary=[],timelineKey='',timelineTask='';
let diffPatch=null,diffDraft=null,diffBusy=false,diffCycle=0;
function clearDiff(){
  ++diffCycle;diffPatch=diffDraft=null;diffBusy=false;
  find('diff-memory').hidden=true;find('diff-memory').open=false;find('diff-memory-text').value='';
  find('diff-memory-result').textContent='';find('diff-memory-save').disabled=false;
  find('diff-review').hidden=true;find('diff-result').hidden=true;find('diff-result').textContent='';
  find('diff-accept').disabled=true;find('diff-preview-button').disabled=false;find('diff-saved').replaceChildren();
}
const states={queued:'等待审批',submitting:'等待 Agent 确认',running:'执行中',cancel_requested:'已请求取消',succeeded:'已成功',failed:'已失败',cancelled:'已取消'};
async function call(path,body,method='POST',signal){
  const response=await fetch(path,{signal,redirect:'error',cache:'no-store',credentials:'omit',headers:{authorization:auth+token,'content-type':'application/json'},
    ...(body&&{method,body:JSON.stringify(body)})});
  if(!response.ok)throw new Error(String(response.status));
  return response.json();
}
${activityLabelsJs}
const showImAssociation=mountImAssociation(find('im-association-preview'),call,choose,button);
function choose(id){
  fallbackUi?.close();fallbackUi=undefined;fallbackTask='';
  showImAssociation();
  retryTask='';syncRetry=undefined;find('acp-retry-review').replaceChildren();
  rollbackTask='';find('rollback-review').replaceChildren();
  resetWorkerEvidence();clearDeviceTaskStatus();closeCapsules();remoteReceipt=approvalNotice=undefined;taskId=id;task=currentRead=followDraft=undefined;followups=[];followLimit=undefined;nodes=[];cursor=0;output.textContent='';
  plan=null;planSteps=[];planDirty=false;planKey='';artifactItems=[];artifactKey='';selectedArtifact=null;++artifactView;clearNotes();clearDiff();timelineItems=[];toolSummary=[];
  if(id&&ownerPreferences)selectCanvas(ownerPreferences.pane);
  render();watch();
}
function button(label,callback){
  const node=document.createElement('button');node.type='button';node.textContent=label;node.addEventListener('click',callback);return node;
}
let executionAvailability,executionSerial=0;
function showExecutionAvailability(next){
  const notice=find('execution-notice');
  const labels={
    no_executor:'当前没有可用的本机执行节点。请在运行端主机检查 Agent 和工作区配置，再启动运行端。已接收的任务不会丢失；仍需正常审批。',
    unknown:'暂时无法核对本机执行节点。已接收的任务会保留，不会在状态未确认时启动。',
  };
  const message=Object.hasOwn(labels,next)?labels[next]:'';
  if(notice.textContent!==message)notice.textContent=message;
  notice.hidden=!message;
  const changed=executionAvailability!==next;
  executionAvailability=next;
  return changed;
}
function clearInbox(){
  feishuReviews?.close();feishuReviews=undefined;
  privateSlackReviews?.close();privateSlackReviews=undefined;
  ++inboxConnection;++executionSerial;clearTimeout(inboxTimer);inboxRevision='';showExecutionAvailability(undefined);
  find('inbox').hidden=true;find('pulse').hidden=true;find('inbox-lanes').replaceChildren();
  ++spendEpoch;spendConfig=null;spendBusy=false;reportedLimitReached=false;
  if(find('spend-dialog').open)find('spend-dialog').close();
  find('spend-value').value='';find('spend-feedback').textContent='';
  find('spend-save').disabled=true;find('spend-value').disabled=true;
}
function startInbox(){
  const current=++inboxConnection;
  if(features.feishuFollowupReviews===true)feishuReviews=mountFeishuReviews(find('feishu-review'),
    find('feishu-review-list'),find('feishu-review-status'),call,choose,button);
  if(features.privateSlackReviews===true)privateSlackReviews=mountPrivateSlackReviews(find('private-slack-review'),
    find('private-slack-list'),find('private-slack-detail'),find('private-slack-status'),call,button);
  async function update(){
    if(current!==inboxConnection)return;
    void privateSlackReviews?.refresh();
    void feishuReviews?.refresh();
    try{
      const request=executionSerial;
      const [{items,executionAvailability:reportedAvailability},observations,spend,limit]=await Promise.all([call('/v1/runtime/tasks'),
        call('/v1/runtime/devices/leases').catch(error=>{if(error.message==='404')return undefined;throw error;}),
        call('/v1/runtime/tasks/reported-spend').catch(()=>undefined),
        call('/v1/runtime/tasks/spend-limit').catch(()=>undefined)]);
      if(current!==inboxConnection)return;
      const configured=Number.isSafeInteger(limit?.limitCents)&&limit.limitCents>0;
      const hasSpend=Number.isSafeInteger(spend?.usdMicros)&&spend.usdMicros>=0;
      const blocked=configured&&hasSpend&&spend.usdMicros>=limit.limitCents*10_000;
      const availabilityChanged=request===executionSerial&&showExecutionAvailability(reportedAvailability);
      const admissionChanged=reportedLimitReached!==blocked||availabilityChanged;
      reportedLimitReached=blocked;
      const panel=find('inbox-lanes'),revision=JSON.stringify([items,blocked,executionAvailability]);
      if(revision!==inboxRevision){
        inboxRevision=revision;
        panel.replaceChildren();
        const lanes={attention:'等待人工介入',running:'正在处理',history:'历史任务'};
        const labels={task:'任务审批',plan:'确认计划',read:'文件读取审批',followup:'后续消息审批',operation:'请在主会话核对操作'};
        for(const [lane,name] of Object.entries(lanes)){
          const rows=items.filter(item=>item.lane===lane);
          if(!rows.length)continue;
          const group=document.createElement('div'),headline=document.createElement('h3');
          group.dataset.lane=lane;headline.textContent=name;group.append(headline);
          for(const item of rows){
            const queued=item.state==='queued'&&item.lane==='running';
            const title=queued?(blocked?'已审批，暂停启动':executionAvailability==='no_executor'?'已审批，等待执行节点':'已审批，等待启动')
              :(labels[item.attention]??states[item.state]??'状态未确认');
            const text=title+' · '+item.id.slice(0,8);
            group.append(button(text,()=>choose(item.id)));
          }
          panel.append(group);
        }
        if(!items.length)panel.textContent='还没有任务';
      }
      find('inbox').hidden=false;
      const pulse=find('pulse');
      pulse.hidden=false;
      if(admissionChanged&&task)render();
      const amountText=hasSpend?'今日（UTC）Agent 上报 $'+(spend.usdMicros/1_000_000).toFixed(2):'今日暂无费用数据';
      const spendLabel=amountText+(configured?' / $'+(limit.limitCents/100).toFixed(2)+(blocked?'（暂停启动新任务）':''):'')+(hasSpend?'，非账单':'');
      const pulseStatus=find('pulse-status');
      if(observations){
        const ages=observations.devices.map(device=>device.observedAgeMs).filter(age=>age!==null);
        pulseStatus.textContent=(ages.length?'最近设备上报：'+Math.floor(Math.min(...ages)/1000)+' 秒前':'设备尚未上报')+' · '+spendLabel;
      }else pulseStatus.textContent=spendLabel;
    }catch{/* Retain the last acknowledged view; a missed refresh is not an empty inbox. */}
    if(current===inboxConnection)inboxTimer=setTimeout(update,1200);
  }
  void update();
}
function markPlan(){planDirty=true;find('plan-confirm').disabled=true;find('plan-save').disabled=!planSteps.length;}
function renderPlan(){
  const canEdit=features.plans&&nodes[0]?.mode==='orchestrate'&&nodes[0]?.depth===0&&task.state==='queued';
  const visible=Boolean(features.plans&&nodes[0]?.mode==='orchestrate'&&nodes[0]?.depth===0&&(canEdit||plan));
  const section=find('plan');
  section.hidden=!visible;
  if(!visible)return;
  const confirmed=plan?.state==='confirmed',editable=canEdit&&!confirmed&&!planBusy;
  find('plan-state').textContent=confirmed?'已确认，选中的子任务还需各自批准。':
    planDirty?'有未保存的改动。':plan?'已保存，确认后生成子任务。':'可手动拆分步骤，确认前不会派生子任务。';
  find('plan-actions').hidden=!canEdit||confirmed;
  find('plan-add').disabled=!editable||planSteps.length>=8;
  find('plan-save').disabled=!editable||!planSteps.length||!planDirty;
  find('plan-confirm').disabled=!editable||!plan||planDirty||!planSteps.some(step=>step.enabled);
  const scopeReview=confirmed&&plan.scopeAssessment;
  find('plan-scope-assess').hidden=scopeReview!=='available';
  find('plan-scope-assess').disabled=planBusy;
  find('plan-scope-state').hidden=!scopeReview;
  find('plan-scope-state').textContent=scopeReview==='recorded'&&plan.reviewAgentSwitch===true?
    '复核是否换 Agent：你已标记范围扩大，计划子任务已执行并退出，父任务失败后也已退出。可用「发起 Agent 接班」自行选择；尚未改派。':scopeReview==='recorded'?'你已标记本版计划范围扩大。父任务和各子任务仍按原计划处理；没有停止、切换或启动 Agent。':
    '只有你确认任务范围扩大时才标记；此操作只保存判断，不批准接班。';
  const root=find('plan-steps');
  const signature=JSON.stringify([taskId,editable,confirmed,planSteps.map(step=>step.id)]);
  if(planKey===signature)return;
  planKey=signature;root.replaceChildren();
  for(const [index,step] of planSteps.entries()){
    const row=document.createElement('div'),label=document.createElement('label');
    const checkbox=document.createElement('input');
    checkbox.type='checkbox';checkbox.checked=step.enabled;checkbox.disabled=!editable;
    checkbox.addEventListener('change',()=>{step.enabled=checkbox.checked;markPlan();});
    label.append(checkbox,document.createTextNode('包含步骤 '+(index+1)));
    const field=document.createElement('textarea');
    field.rows=2;field.maxLength=3000;field.value=step.text;field.disabled=!editable;
    field.setAttribute('aria-label','步骤 '+(index+1)+' 内容');
    field.addEventListener('input',()=>{step.text=field.value;markPlan();});
    row.append(label,field);
    if(editable)row.append(button('移除步骤 '+(index+1),()=>{
      planSteps=planSteps.filter(current=>current.id!==step.id);markPlan();renderPlan();
    }));
    root.append(row);
  }
}
function renderArtifacts(){
  const panel=find('artifacts');
  panel.hidden=!features.artifacts;
  if(panel.hidden)return;
  const list=find('artifact-list'),signature=JSON.stringify(artifactItems);
  if(signature!==artifactKey){
    artifactKey=signature;list.replaceChildren();
    for(const item of artifactItems){
      list.append(button(item.name,async()=>{
        const own=taskId,version=++artifactView;
        selectedArtifact=null;clearNotes();clearDiff();renderArtifacts();
        try{
          const route='/v1/runtime/tasks/'+own+'/artifacts/'+item.id;
          const [result,comments]=await Promise.all([call(route),call(route+'/notes')]);
          if(own!==taskId||version!==artifactView)return;
          selectedArtifact=result.item;notes=comments.items;renderArtifacts();
          if(/\.(?:diff|patch)$/i.test(result.item.name))await openDiff(own,version,route).catch(()=>{
            if(own===taskId&&version===artifactView)status.textContent='此 Diff 只显示原文，不支持按块审批。';
          });
        }catch{if(own===taskId&&version===artifactView)status.textContent='没有读取到该产物。';}
      }));
    }
    if(!artifactItems.length)list.textContent='暂无产物';
  }
  const title=find('artifact-label'),preview=find('artifact-preview');
  title.hidden=preview.hidden=!selectedArtifact;
  title.textContent=selectedArtifact?.name??'';
  // Avoid replacing the single preview text node while the user is selecting a quotation.
  const text=selectedArtifact?.text??'';
  if(preview.textContent!==text)preview.textContent=text;
  find('artifact-notes').hidden=!selectedArtifact;
  const offer=features.followups&&task.state==='running'&&!task.cancellationRequested&&!(followLimit&&followLimit.confirmed>=followLimit.maximum);
  const canRemember=features.memories&&!task.externalRequest;
  const listKey=JSON.stringify([taskId,selectedArtifact?.id,offer,canRemember,notes]);
  if(notesKey!==listKey){
    notesKey=listKey;const noteList=find('note-list');noteList.replaceChildren();
    for(const entry of notes){
      const row=document.createElement('li'),quote=document.createElement('blockquote'),body=document.createElement('p');
      quote.textContent=entry.quote;body.textContent=entry.comment;
      row.append(quote,body);
      if(offer)row.append(button('将这条批注送入后续审批',async()=>{
        const own=taskId,version=artifactView,key=selectedArtifact?.id;
        if(!key)return;
        const route='/v1/runtime/tasks/'+own+'/artifacts/'+key+'/notes/'+entry.id+'/followup';
        try{
          const {item,duplicate}=await call(route,{sha256:entry.sha256});
          if(own!==taskId||version!==artifactView)return;
          status.textContent=duplicate?'这条批注的后续审批：'+(followStates[item.state]??'状态未确认')+'。':
            '批注已送审，尚未发送给 Agent。';
          selectCanvas('session');watch();
        }catch{if(own===taskId&&version===artifactView)status.textContent='未能送审，或当前会话已结束。';}
      }));
      if(canRemember&&new TextEncoder().encode(entry.comment.trim()).length<=512){
        const save=button('将批注保存为规则',async()=>{
          const own=taskId,version=artifactView,key=selectedArtifact?.id;
          if(!key||save.disabled||!confirm('把这条批注的文字保存为当前工作区规则？引文不会保存，只影响未来的新 Web 任务。'))return;
          const route='/v1/runtime/tasks/'+own+'/artifacts/'+key+'/notes/'+entry.id+'/remember';
          save.disabled=true;
          try{
            await call(route,{sha256:entry.sha256});
            if(own===taskId&&version===artifactView){save.textContent='已保存为规则';status.textContent='批注已保存为工作区规则。';}
          }catch{
            if(own===taskId&&version===artifactView){save.disabled=false;status.textContent='未能保存：规则可能重复、超限或批注版本已变更。';}
          }
        });
        row.append(save);
      }
      noteList.append(row);
    }
  }
}
const openDiff=async(own,version,route)=>{
  const [{patch},{items}]=await Promise.all([call(route+'/diff'),call('/v1/runtime/tasks/'+own+'/accepted-diffs')]);
  if(own!==taskId||version!==artifactView)return;
  diffPatch=patch;
  find('diff-memory').hidden=!features.memories||Boolean(task?.externalRequest);
  find('diff-review').hidden=false;find('diff-path').textContent=patch.path;
  const base=find('diff-base'),choices=find('diff-hunks');base.replaceChildren();choices.replaceChildren();
  base.add(new Option('选择基准快照',''));
  const name=patch.path.split('/').at(-1);
  for(const item of artifactItems.filter(item=>item.id!==selectedArtifact.id&&item.name===name))
    base.add(new Option(item.name+' · '+item.sha256.slice(0,12),item.id));
  const prefixes={context:' ',add:'+',remove:'-'};
  for(const [number,hunk] of patch.hunks.entries()){
    const wrapper=document.createElement('div'),label=document.createElement('label'),check=document.createElement('input');
    const lines=document.createElement('pre');check.type='checkbox';check.value=hunk.id;
    label.append(check,document.createTextNode('包含变更块 '+(number+1)+' · 第 '+hunk.oldStart+' 行'));
    lines.textContent=hunk.lines.map(line=>prefixes[line.kind]+line.text).join('\n');
    wrapper.append(label,lines);choices.append(wrapper);
  }
  showSavedDiffs(own,version,items);
};
find('diff-memory-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const result=find('diff-memory-result'),save=find('diff-memory-save'),field=find('diff-memory-text');
  const own=taskId,version=artifactView,artifact=selectedArtifact,body=field.value.trim();
  if(!artifact||!diffPatch||save.disabled||!body||find('diff-memory').hidden)return;
  if(new TextEncoder().encode(body).length>512){result.textContent='规则不能超过 512 字节。';return;}
  save.disabled=true;result.textContent='';
  try{
    await call('/v1/runtime/tasks/'+own+'/artifacts/'+artifact.id+'/diff/remember',{sha256:artifact.sha256,body});
    if(own===taskId&&version===artifactView){field.value='';result.textContent='已保存规则，未应用此 Diff。';}
  }catch{
    if(own===taskId&&version===artifactView)result.textContent='未能保存：规则可能重复、超限或 Diff 版本已变更。';
  }finally{if(own===taskId&&version===artifactView)save.disabled=false;}
});
function showSavedDiffs(own,version,items){
  const saved=find('diff-saved');saved.replaceChildren();
  for(const item of items.filter(item=>item.patchId===selectedArtifact.id)){
    saved.append(button('打开已接受快照 '+item.digest.slice(0,12),async()=>{
      clearDiffDraft();
      const stage=diffCycle;
      try{
        const result=await call('/v1/runtime/tasks/'+own+'/accepted-diffs/'+item.digest);
        if(own!==taskId||version!==artifactView||stage!==diffCycle)return;
        const preview=find('diff-result');preview.textContent=result.item.text;preview.hidden=false;
      }catch{if(own===taskId&&version===artifactView)status.textContent='快照不可读。';}
    }));
  }
}
function clearDiffDraft(){
  ++diffCycle;diffDraft=null;diffBusy=false;
  find('diff-result').hidden=true;find('diff-result').textContent='';
  find('diff-accept').disabled=true;find('diff-preview-button').disabled=false;
}
find('diff-review').addEventListener('change',clearDiffDraft);
async function reviewDiff(accept){
  if(!taskId||!selectedArtifact||!diffPatch||diffBusy||accept&&!diffDraft)return;
  const own=taskId,version=artifactView,stage=++diffCycle;
  const controls=[find('diff-preview-button'),find('diff-accept')],result=find('diff-result');
  const payload=accept?diffDraft:{baseId:find('diff-base').value,
    hunks:[...find('diff-hunks').querySelectorAll('input:checked')].map(input=>input.value)};
  if(!payload.baseId||!payload.hunks.length){status.textContent='请选择基准快照和至少一个变更块。';return;}
  const route='/v1/runtime/tasks/'+own+'/artifacts/'+selectedArtifact.id+'/diff/';
  diffBusy=true;controls.forEach(node=>node.disabled=true);
  const current=()=>own===taskId&&version===artifactView&&stage===diffCycle;
  if(!accept){diffDraft=null;result.hidden=true;}
  try{
    const {item}=await call(route+(accept?'accept':'review'),payload);
    if(!current())return;
    diffDraft=accept?null:{...payload,digest:item.digest};
    result.textContent=item.text;result.hidden=false;
    status.textContent=accept?'已保存接受的快照；工作区没有修改。':'请核对预览，再接受所选变更。';
    if(accept){
      const saved=await call('/v1/runtime/tasks/'+own+'/accepted-diffs').catch(()=>null);
      if(current()&&saved)showSavedDiffs(own,version,saved.items);
    }
  }catch{
    if(current())status.textContent=accept?'未确认保存，重新打开产物可查看已接受快照。':'所选变更与基准快照不匹配。';
  }finally{
    if(current()){diffBusy=false;controls[0].disabled=false;controls[1].disabled=!diffDraft;}
  }
}
find('diff-preview-button').addEventListener('click',()=>reviewDiff(false));
find('diff-accept').addEventListener('click',()=>reviewDiff(true));

const canvasPanes=['session','artifacts','browser'];
function selectCanvas(target,focus=false){
  if(target==='artifacts'&&!features.artifacts)target='session';
  canvasPane=target;
  if(target!=='session'&&find('worker-evidence').open)resetWorkerEvidence();
  for(const pane of canvasPanes){
    const tab=find('canvas-tab-'+pane),current=pane===target;
    tab.setAttribute('aria-selected',String(current));tab.tabIndex=current?0:-1;
    find('canvas-'+pane).hidden=!current;
    if(current&&focus)tab.focus();
  }
}
for(const pane of canvasPanes)find('canvas-tab-'+pane).addEventListener('click',()=>selectCanvas(pane));
find('canvas-tabs').addEventListener('keydown',event=>{
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
  const enabled=canvasPanes.filter(pane=>!find('canvas-tab-'+pane).hidden);
  const current=enabled.indexOf(canvasPane),last=enabled.length-1;
  const next=event.key==='Home'?0:event.key==='End'?last:
    (current+(event.key==='ArrowRight'?1:last)+enabled.length)%enabled.length;
  event.preventDefault();selectCanvas(enabled[next],true);
});
function workerVisible(){return canvasPane==='session'&&find('worker-evidence').open;}
function resetWorkerEvidence(){
  find('worker-evidence').open=false;
  clearWorkerOutput();
}
function clearWorkerOutput(){
  liveOutputController?.abort();liveOutputController=undefined;
  output.textContent='';cursor=0;
  const details=find('tool-summary');details.hidden=true;details.open=false;
  details.querySelector('ul').replaceChildren();
}
function openWorkerEvidence(focus=false){
  if(!taskId)return;
  selectCanvas('session');
  const evidence=find('worker-evidence');evidence.open=true;
  if(focus)evidence.querySelector('summary').focus();
}
find('worker-details-open').addEventListener('click',()=>openWorkerEvidence(true));
find('worker-evidence').addEventListener('toggle',()=>{
  if(!workerVisible())clearWorkerOutput();
  if(taskId){renderTimeline();watch();}
});
function renderBranch(){
  const current=nodes.find(node=>node.id===taskId);
  const root=nodes.find(node=>node.parentId===null)??current;
  if(current?.parentId)tree.append(button('返回父任务',()=>choose(current.parentId)));
  if(!root){tree.textContent='没有可显示的会话。';return;}
  const visited=new Set();
  function childrenOf(node,levels){
    const row=document.createElement('li');visited.add(node.id);
    const marker=(node.depth?'子任务 '+node.depth:'主任务')+' · '+(states[node.state]??'状态未确认');
    if(node.id===taskId){row.textContent=marker+'（当前）';row.setAttribute('aria-current','true');}
    else row.append(button(marker,()=>choose(node.id)));
    const elapsed=document.createElement('span');elapsed.dataset.elapsedFor=node.id;row.append(elapsed);
    const children=nodes.filter(child=>child.parentId===node.id&&!visited.has(child.id));
    if(children.length&&levels>0){
      const branch=document.createElement('ol');
      for(const child of children)if(!visited.has(child.id))branch.append(childrenOf(child,levels-1));
      row.append(branch);
    }
    return row;
  }
  const branch=document.createElement('ol');branch.append(childrenOf(root,2));tree.append(branch);
}
function renderTimeline(){
  const panel=find('timeline-panel'),list=find('timeline-list');panel.hidden=!features.timeline;
  if(panel.hidden)return;
  const detailsVisible=workerVisible();
  const key=JSON.stringify([taskId,timelineItems,detailsVisible,detailsVisible?toolSummary:[]]);
  if(key===timelineKey)return;
  const report=find('tool-summary'),stats=report.querySelector('ul'),same=timelineTask===taskId;
  if(!same)report.open=false;
  report.hidden=!detailsVisible||!toolSummary.length;stats.replaceChildren();
  const labels=toolLabels;
  for(const item of detailsVisible?toolSummary:[]){
    if(!labels[item.kind]||!['completed','failed'].includes(item.status))continue;
    const row=document.createElement('li');
    row.textContent=labels[item.kind]+' · '+(item.status==='completed'?'完成':'失败')+' '+item.count+' 次';
    stats.append(row);
  }
  const opened=new Set(timelineTask===taskId?
    [...list.querySelectorAll('details[open]')].map(item=>item.dataset.seq):[]);
  timelineTask=taskId;timelineKey=key;list.replaceChildren();
  for(const item of timelineItems){
    const label=timelineLabels[item.kind+'.'+item.state];
    if(!label)continue;
    const card=document.createElement('details'),title=document.createElement('summary'),when=document.createElement('time');
    card.dataset.seq=String(item.seq);card.open=opened.has(card.dataset.seq);
    title.textContent=label;
    const observed=new Date(item.at);when.dateTime=observed.toISOString();when.textContent=observed.toLocaleString();
    card.append(title,when);
    if(item.kind==='output'){
      const link=document.createElement('a');link.href='#output';link.textContent='查看终端输出';link.addEventListener('click',event=>{event.preventDefault();openWorkerEvidence(true);});
      card.append(document.createTextNode(' · '),link);
    }
    list.append(card);
  }
  if(!list.childElementCount)list.textContent='还没有可确认的时间线记录。';
}
find('handoff-start').addEventListener('click',()=>{
  if(!task?.manualHandoff)return;
  const own=taskId,key=token;
  void openManualHandoff((path,body)=>call('/v1/runtime/tasks/'+own+path,body,'POST',AbortSignal.timeout(4500)),
    ()=>own===taskId&&key===token,choose);
});
find('handoff-next').addEventListener('click',()=>{
  const next=task?.handoffNext?.id;
  if(typeof next==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(next))choose(next);
});
function render(){
  taskSection.hidden=!task;
  const canReview=token&&features.imAssociationPreview===true&&task?.id===taskId&&!task.cancellationRequested&&
    (task.state==='queued'&&task.approval?.state==='pending'||task.state==='submitting'||task.state==='running');
  showImAssociation(canReview?taskId:undefined,task?.externalRequest?.source);
  // A receipt alone is not a preview. Wait for the owned detail with the same digest.
  const review=task?.approval?.state==='pending'&&task.promptReview?.actionDigest===task.approval.actionDigest?
    task.promptReview.text:'';
  const reviewText=find('prompt-review-text');
  if(reviewText.textContent!==review)reviewText.textContent=review;
  find('prompt-review').hidden=!review;
  const target=agentReview(task?.agentTarget),displayTarget=find('agent-target-review');
  displayTarget.hidden=!review||target==='';displayTarget.textContent=review?(target??'执行体无法核对，不能批准。'):'';
  const acp=acpSelectionReview(task?.acpSelection),selection=find('acp-selection-review');
  approve.textContent=task?.acpSelection?.permission==='full'?'确认完全访问并执行':'批准执行';
  selection.hidden=!review||acp==='';selection.textContent=review?(acp??'无法核对固定模型，不可批准。'):'';
  const handoffContext=find('handoff-context'),handoff=review?task?.handoffReview:undefined;
  handoffContext.hidden=!handoff;
  const access={read:'只读','approved-writes':'仅已批准写入',unrestricted:'不受限'};
  const handoffReview=handoff?(handoff.repeatedFailureReview===true?'原任务和已审批重试均已失败并退出。备用 Agent 等待单独审批，尚未启动。\n':handoff.automaticProviderReview===true?'原 Agent 确认限流。Rundo 已准备接班，尚未启动。\n':'')+
    '接班 Agent：'+handoff.target+' · '+(access[handoff.access]??'权限未确认')+
    '\n参考摘要（不是指令）：'+handoff.summary+'\n产物引用：'+handoff.artifactCount+' 项（不发送文件正文）':'';
  if(handoffContext.textContent!==handoffReview)handoffContext.textContent=handoffReview;
  const fallbackId=features.fallbackLaunch===true&&token&&task?.id===taskId&&!task.externalRequest&&!task.handoff&&taskId;
  if(fallbackId!==fallbackTask){
    fallbackUi?.close();fallbackUi=undefined;fallbackTask=fallbackId;
    if(fallbackId){
      const own=fallbackId,key=token;
      const live=()=>taskId===own&&token===key&&fallbackTask===own;
      const pending=()=>{
        const a=task?.approval;
        return live()&&task?.state==='queued'&&a?.state==='pending'&&task.promptReview?.text&&
          task.promptReview.actionDigest===a.actionDigest&&!task.acpSelection&&!task.cancellationRequested&&
          task.registrationUnavailable!==true&&task.privateRulesUnavailable!==true&&plan?.state!=='pending'?{id:a.id,digest:a.actionDigest}:undefined;
      };
      fallbackUi=mountFallbackLaunch(find('fallback-launch'),own,pending,
        (suffix,body)=>call('/v1/runtime/tasks/'+own+'/fallback-launch'+suffix,body,'POST',AbortSignal.timeout(5000)),live,choose);
    }
  }else fallbackUi?.sync();
  const next=find('handoff-next'),successor=task?.handoffNext;
  find('handoff-start').hidden=task?.manualHandoff!==true;
  next.hidden=!successor;
  next.textContent='查看接班任务'+(successor?' · '+(states[successor.state]??'状态未确认'):'');
  const retryBox=find('acp-retry-review'),retryState=task?.retry;
  retryBox.hidden=!retryState;
  if(!retryState){retryTask='';syncRetry=undefined;retryBox.replaceChildren();}
  else if(retryTask!==taskId){
    retryTask=taskId;const own=taskId,key=token;
    syncRetry=mountAcpRetryReview(retryBox,retryState,(suffix,body)=>call('/v1/runtime/tasks/'+own+'/retry'+suffix,body),
      ()=>taskId===own&&token===key&&!!task?.retry,choose);
  }else syncRetry?.(retryState);
  const receiptSummary=find('execution-summary');
  receiptSummary.textContent=task?.executionSummary??'';
  receiptSummary.hidden=!receiptSummary.textContent;
  const rollback=find('rollback-review');
  rollback.hidden=task?.rollbackReview!==true;
  if(!rollback.hidden&&rollbackTask!==taskId){
    rollbackTask=taskId;
    const own=taskId,key=token;
    mountRollbackReview(rollback,(step,body)=>call('/v1/runtime/tasks/'+own+'/rollback/'+step,body),
      ()=>taskId===own&&token===key&&task?.rollbackReview===true);
  }
  if(!task)return;
  phase.textContent=task.registrationUnavailable===true?'原执行器登记不可用。请核对，不会自动改派。':task.privateRulesUnavailable===true?'私有规则与当前工作区登记不匹配；请恢复原登记，或重新提交新任务。':task.state==='queued'&&task.approval?.state==='approved'?
    (reportedLimitReached?'已审批，因达到上报费用阈值暂停启动':
      executionAvailability==='no_executor'?'已审批，等待执行节点':'已审批，等待启动'):(states[task.state]??'状态未确认');
  const external=find('external-request');
  const source={slack:'Slack',feishu:'飞书',telegram:'Telegram',dingtalk:'钉钉'}[task.externalRequest?.source];
  external.hidden=!source;
  const preview=external.hidden?'':'来自 '+source+' 的请求：\n'+task.externalRequest.text;
  if(external.textContent!==preview)external.textContent=preview;
  const notice=find('send-approval-notice'),noticeReceipt=find('approval-notice-receipt');
  notice.hidden=approvalNotice!==null||task.approval?.state!=='pending';notice.disabled=noticeBusy;
  noticeReceipt.hidden=!approvalNotice;
  noticeReceipt.textContent=approvalNotice==='sent'?'已向原渠道发送审批通知。':
    approvalNotice?'审批通知结果待核对，不会重复发送。':'';
  const send=find('send-status'),receipt=find('send-status-receipt');
  send.hidden=remoteReceipt!==null;send.disabled=receiptBusy;
  receipt.hidden=remoteReceipt===null||remoteReceipt===undefined;
  receipt.textContent=remoteReceipt==='sent'?'已向原渠道发送任务状态。':
    remoteReceipt?'发送结果待核对，不会重复发送。':'';
  approve.disabled=target===null||task.registrationUnavailable===true||task.privateRulesUnavailable===true||acp===null||task.approval?.state!=='pending'||plan?.state==='pending'||!(review||source&&!task.handoff);
  renderPlan();renderArtifacts();renderTimeline();
  cancel.disabled=!['queued','submitting','running'].includes(task.state);
  readActions.hidden=readPath.hidden=!currentRead;
  readPath.textContent=currentRead?'允许读取 '+currentRead.path+' ？':'';
  const cap=find('followup-cap');
  const bounded=!task.handoff&&features.followups&&Number.isSafeInteger(followLimit?.maximum)&&Number.isSafeInteger(followLimit?.confirmed);
  cap.hidden=!bounded;
  cap.textContent=bounded?'本次运行已确认追加 '+followLimit.confirmed+' / '+followLimit.maximum+' 轮。只限制 Rundo 追加的提示，不限制 Agent 内部工具、推理或费用。'+
    (followLimit.uncertain?'另有一条发送结果未确认，不会自动重试。':''):'';
  followForm.hidden=(bounded&&followLimit.confirmed>=followLimit.maximum)||task.handoff===true||!features.followups||task.state!=='running'||task.cancellationRequested;
  const treeKey=JSON.stringify([taskId,nodes.map(({elapsedMs,contextUsed,contextSize,...node})=>node)]);
  if(treeRevision!==treeKey){
  treeRevision=treeKey;tree.replaceChildren();
  renderBranch();
  }
  const elapsedById=new Map(nodes.map(node=>[node.id,node]));
  for(const label of tree.querySelectorAll('[data-elapsed-for]')){
    const node=elapsedById.get(label.dataset.elapsedFor),ms=node?.elapsedMs;
    const duration=Number.isFinite(ms)&&ms>=0?' · 已运行 '+Math.floor(ms/1000)+' 秒':'';
    const tokens=Number.isFinite(node?.contextUsed)&&Number.isFinite(node?.contextSize)?
      ' · 上下文 '+node.contextUsed+'/'+node.contextSize+' tokens':'';
    const text=duration+tokens;
    if(label.textContent!==text)label.textContent=text;
  }
  const followKey=JSON.stringify([taskId,task.state,task.cancellationRequested,followups]);
  if(followRevision!==followKey){
  followRevision=followKey;followList.replaceChildren();
  for(const item of followups){
    const card=document.createElement('div'),label=document.createElement('p'),sample=document.createElement('p');
    label.textContent=(item.mode==='steer'?'转向':'追加')+' · '+(followStates[item.state]??'状态未确认');
    sample.textContent=item.text;
    card.append(label,sample);
    if(item.state==='pending'&&task.state==='running'&&!task.cancellationRequested){
      card.append(button('批准这条后续消息',()=>act('followups/'+item.id+'/approval',{digest:item.digest,decision:'approve'})),
        button('拒绝',()=>act('followups/'+item.id+'/approval',{digest:item.digest,decision:'reject'})));
    }
    followList.append(card);
  }
  }
}
find('send-approval-notice').addEventListener('click',async()=>{
  if(noticeBusy||approvalNotice!==null||task?.approval?.state!=='pending')return;
  const own=taskId,{id:approvalId,actionDigest}=task.approval;noticeBusy=true;render();
  try{
    const result=await call('/v1/runtime/tasks/'+own+'/send-approval-notice',{approvalId,actionDigest});
    if(own===taskId){approvalNotice=result.approvalNotice;status.textContent='已通知原渠道到工作台查看审批。';}
  }catch{if(own===taskId)status.textContent='审批通知未确认，请核对任务状态和原渠道。';}
  finally{noticeBusy=false;if(own===taskId){render();watch();}}
});
find('send-status').addEventListener('click',async()=>{
  if(receiptBusy||remoteReceipt!==null||!task)return;
  const own=taskId;receiptBusy=true;render();
  try{
    const result=await call('/v1/runtime/tasks/'+own+'/send-status',{state:task.state});
    if(own===taskId){remoteReceipt=result.statusDelivery;status.textContent='已向原渠道发送任务状态。';}
  }catch{if(own===taskId)status.textContent='发送结果未确认，请核对原渠道，不要重复发送。';}
  finally{receiptBusy=false;if(own===taskId){render();watch();}}
});
let liveOutputController;
function addChunks(chunks){
  if(!workerVisible())return;
  for(const chunk of chunks){
    if(!Number.isSafeInteger(chunk.seq)||chunk.seq<=cursor||chunk.seq>128||typeof chunk.text!=='string')continue;
    output.textContent+=chunk.text;cursor=chunk.seq;
  }
}
async function liveOutput(route,ownCycle,signal){
  try{
    const response=await fetch(route+'/output-stream?after='+cursor,{redirect:'error',credentials:'omit',cache:'no-store',
      headers:{authorization:auth+token},signal});
    if(!response.ok||!response.body||!response.headers.get('content-type')?.startsWith('text/event-stream'))return;
    const reader=response.body.getReader(),decoder=new TextDecoder();
    let pending='';
    try{
      while(cycle===ownCycle&&!signal.aborted){
        const packet=await reader.read();if(packet.done)return;
        pending+=decoder.decode(packet.value,{stream:true});
        let boundary;
        while((boundary=pending.indexOf('\n\n'))>=0){
          const part=pending.slice(0,boundary);pending=pending.slice(boundary+2);
          if(part.length>200_000)throw Error();
          const row=part.split('\n').find(line=>line.startsWith('data: '));
          if(row&&cycle===ownCycle&&!signal.aborted){
            const chunks=JSON.parse(row.slice(6));if(Array.isArray(chunks))addChunks(chunks);
          }
        }
        if(pending.length>200_000)throw Error();
      }
    }finally{await reader.cancel().catch(()=>{});}
  }catch{/* Existing bounded JSON refresh remains the fallback. */}
}
function watch(){
  const ownCycle=++cycle;
  clearTimeout(timer);liveOutputController?.abort();liveOutputController=undefined;
  if(taskId&&workerVisible()&&features.liveOutput){
    liveOutputController=new AbortController();
    const signal=liveOutputController.signal,route='/v1/runtime/tasks/'+taskId;
    void (async()=>{
      while(cycle===ownCycle&&!signal.aborted){
        await liveOutput(route,ownCycle,signal);
        if(signal.aborted)return;
        // Renew finite subscriptions, and back off if a proxy buffers or denies streaming.
        await new Promise(resolve=>setTimeout(resolve,750));
      }
    })();
  }

  let terminalObserved=null;
  async function tick(){
    const route='/v1/runtime/tasks/'+taskId;
    try{
      const [next,chunks,read,treeResult,updates,planResult,artifactResult,timelineResult]=await Promise.all([call(route),workerVisible()?call(route+'/output?after='+cursor):{chunks:[]},
        call(route+'/read-approval').catch(error=>{if(error.message==='404')return undefined;throw error;}),
        call(route+'/tree'),features.followups?call(route+'/followups'):undefined,
        features.plans?call(route+'/plan').catch(error=>{if(error.message==='404')return undefined;throw error;}):undefined,
        features.artifacts?call(route+'/artifacts'):undefined,features.timeline?call(route+'/timeline'):undefined]);
      if(cycle!==ownCycle)return;
      task=next.task;remoteReceipt=next.statusDelivery;
      if(task.outputIncomplete)status.textContent='回复超过保存上限，以下内容不完整。';
      approvalNotice=next.approvalNotice;currentRead=read?.ticket;nodes=treeResult.nodes;followups=updates?.items??[];followLimit=updates?.turnLimit;artifactItems=artifactResult?.items??[];timelineItems=timelineResult?.items??[];toolSummary=timelineResult?.toolSummary??[];
      if(!planDirty&&!planBusy&&plan?.revision!==planResult?.plan.revision){
        plan=planResult?.plan??null;planSteps=plan?.steps.map(step=>({...step}))??[];planKey='';
      }else if(!planBusy&&planResult?.plan.state==='confirmed')plan=planResult.plan;
      // Polling can race the live stream; sequence numbers, not receipt order, own the cursor.
      addChunks(chunks.chunks);
      render();
      if(['succeeded','failed','cancelled'].includes(task.state)&&chunks.chunks.length<32&&
        nodes.every(node=>['succeeded','failed','cancelled'].includes(node.state))){
        // A sibling request in Promise.all may have read before completion. Make one final
        // read after this terminal observation so the timeline and output cannot freeze stale.
        if(terminalObserved===task.state){liveOutputController?.abort();return;}
        terminalObserved=task.state;
      }else terminalObserved=null;
    }catch{if(cycle===ownCycle)status.textContent='暂时读不到任务，正在重试。';}
    if(cycle===ownCycle)timer=setTimeout(tick,600);
  }
  if(taskId)void tick();
}
function renderCapsules(){
  const selected=find('capsule-selection');selected.replaceChildren();
  for(const item of capsuleItems)selected.append(button('移除 '+item.name,()=>{
    capsuleItems=capsuleItems.filter(value=>value.id!==item.id);renderCapsules();
  }));
}
function closeCapsules(){
  ++capsuleIntent;capsuleTyped=null;find('capsule-chooser').hidden=true;find('capsule-items').replaceChildren();
  find('capsule-path').value='';find('capsule-add-file').disabled=false;
}
function attachCapsule(item){
  if(capsuleItems.some(value=>value.id===item.id)){closeCapsules();return;}
  if(capsuleItems.length>=3){status.textContent='每个任务最多附加 3 个快照。';return;}
  const typed=capsuleTyped;
  capsuleItems=[...capsuleItems,item];renderCapsules();closeCapsules();
  const input=find('prompt');
  if(typed&&input.selectionStart===typed.at&&input.value===typed.value)
    input.setRangeText('',typed.at-1,typed.at,'end');
  input.focus();
}
async function addCapsuleFile(){
  const own=taskId,request=capsuleIntent,field=find('capsule-path'),control=find('capsule-add-file');
  const relativePath=field.value.trim();
  if(!own||!relativePath||control.disabled)return;
  if(capsuleItems.length>=3){status.textContent='每个任务最多附加 3 个快照。';return;}
  control.disabled=true;
  try{
    const {item}=await call('/v1/runtime/tasks/'+own+'/context-files',{relativePath});
    if(own===taskId&&request===capsuleIntent){attachCapsule(item);status.textContent='已附加只读文件快照，尚未启动任务。';}
  }catch{if(own===taskId&&request===capsuleIntent)status.textContent='无法添加此文件。请核对路径及 4 KiB 上限。';}
  finally{if(request===capsuleIntent)control.disabled=false;}
}
find('capsule-add-file').addEventListener('click',addCapsuleFile);
find('capsule-path').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();void addCapsuleFile();}});
async function openCapsules(typed){
  if(!features.contextCapsules)return;
  const request=++capsuleIntent,chooser=find('capsule-chooser'),list=find('capsule-items');
  capsuleTyped=typed;chooser.hidden=false;find('capsule-file').hidden=!taskId;find('capsule-add-file').disabled=false;
  list.textContent='正在查找私有快照…';
  try{
    const {items}=await call('/v1/runtime/tasks/context-capsules');
    if(request!==capsuleIntent)return;
    list.replaceChildren();
    for(const item of items)list.append(button(item.name+' · '+item.sha256.slice(0,12),()=>attachCapsule(item)));
    if(!items.length)list.textContent='没有可添加的小型产物快照。';
  }catch{if(request===capsuleIntent)list.textContent='暂时无法读取可用快照。';}
}
find('capsule-open').addEventListener('click',()=>openCapsules());
find('capsule-close').addEventListener('click',closeCapsules);
find('prompt').addEventListener('input',event=>{
  const input=event.target,at=input.selectionStart;
  if(event.data==='@'&&at>0&&input.value.charAt(at-1)==='@')void openCapsules({at,value:input.value});
});
function showPreferences(){
  const dialog=find('preferences-dialog'),mode=find('preferences-mode'),pane=find('preferences-pane');
  mode.options[1].disabled=!features.orchestration;pane.options[1].disabled=!features.artifacts;
  mode.value=ownerPreferences?.mode==='orchestrate'&&features.orchestration?'orchestrate':'direct';
  pane.value=ownerPreferences?.pane==='browser'||ownerPreferences?.pane==='artifacts'&&features.artifacts?
    ownerPreferences.pane:'session';
  mode.disabled=pane.disabled=preferencesBusy;
  const info=features.operatorSettings;
  const names={slack:'Slack',feishu:'飞书',telegram:'Telegram',dingtalk:'钉钉'};
  const channels=(info?.channels??[]).map(channel=>names[channel]).filter(Boolean);
  const pluginNames=info?.plugins??[];
  find('settings-agent-status').textContent=info?.driver?'当前运行驱动：'+info.driver+'。'+
    (pluginNames.length?'已装入扩展：'+pluginNames.join('、')+'。':'未装入扩展。'):'未收到运行端配置。';
  find('settings-connection-status').textContent=(info?.deviceTunnel?'设备隧道已配置':'未配置设备隧道')+
    '；'+(channels.length?'已配置接单：'+channels.join('、'):'未配置 IM 接单')+'。配置不代表已在线。';
  find('agent-readiness').hidden=info?.agentReadiness!==true;
  const edit=info?.editableControls===true;
  find('agent-controls').hidden=find('runtime-control-save').hidden=!edit;
  find('im-operator-controls').hidden=!edit||channels.length===0;
  find('device-management').hidden=!info?.deviceTunnel;
  find('settings-read-status').textContent=info?.readReview?'本机文件读取可以请求单次审批。':'当前运行端未开放文件读取审批。';
  return dialog;
}
function clearAgentReadiness(){
  ++agentReadSerial;
  find('agent-readiness-result').textContent='';find('agent-readiness-check').disabled=false;
}
find('agent-readiness-check').addEventListener('click',async()=>{
  const dialog=find('preferences-dialog'),details=find('settings-agent'),button=find('agent-readiness-check');
  if(!dialog.open||!details.open||features.operatorSettings?.agentReadiness!==true)return;
  const serial=++agentReadSerial,field=find('agent-readiness-result');
  const current=()=>dialog.open&&details.open&&serial===agentReadSerial;
  button.disabled=true;field.textContent='正在检查已登记 Agent…';
  try{
    const report=await call('/v1/runtime/tasks/agent-readiness',{});
    if(!current())return;
    if(report.registration!=='registered'){
      field.textContent='本机登记已失效或不可用；未检查连接或认证。';
      return;
    }
    if(report.handshake==='version_mismatch'){
      field.textContent=report.label+'：返回 ACP v1，此运行端需要 ACP v2。未检查登录，也未创建会话。';return;
    }
    const authLabels={authenticated:'Agent 报告已认证',unauthenticated:'Agent 报告需要登录',
      not_required:'Agent 报告无需认证',unknown:'认证未知，未确认登录'};
    const label=Object.hasOwn(authLabels,report.authentication)?authLabels[report.authentication]:authLabels.unknown;
    field.textContent=report.label+'：已登记；ACP v2 '+(report.handshake==='confirmed'?'握手通过':'握手未确认')+
      '；'+label+'。这不是任务执行结果。';
  }catch{if(current())field.textContent='本次检查无结果；不能据此判断是否登录。';}
  finally{if(current())button.disabled=false;}
});
find('settings-agent').addEventListener('toggle',()=>{if(!find('settings-agent').open)clearAgentReadiness();});
find('preferences-dialog').addEventListener('close',clearAgentReadiness);
const controlsEndpoint='/v1/runtime/tasks/operator-controls';
function newControlsView(){
  const serial=++controlOp,dialog=find('preferences-dialog'),button=find('apply-operator-controls');
  liveControls=undefined;button.disabled=true;find('pause-agent-starts').disabled=true;
  find('im-pause-list').replaceChildren();
  if(!features.operatorSettings?.editableControls||!dialog.open)return;
  return call(controlsEndpoint).then(({controls})=>{
    if(serial!==controlOp||!dialog.open)return;
    liveControls=controls;
    find('pause-agent-starts').checked=controls.pauseStarts;
    find('pause-agent-starts').disabled=false;
    const labels={slack:'Slack',feishu:'飞书',telegram:'Telegram',dingtalk:'钉钉'};
    const container=find('im-pause-list');
    for(const provider of features.operatorSettings.channels??[]){
      if(!Object.hasOwn(labels,provider))continue;
      const label=document.createElement('label'),input=document.createElement('input');
      input.type='checkbox';input.value=provider;input.checked=controls.pausedChannels.includes(provider);
      label.append(input,'暂停 '+labels[provider]+' 接单');container.append(label);
    }
    button.disabled=false;
  }).catch(()=>{
    if(serial===controlOp&&dialog.open)find('operator-control-feedback').textContent='运行设置暂时不可读。';
  });
}
find('apply-operator-controls').addEventListener('click',async()=>{
  const dialog=find('preferences-dialog'),button=find('apply-operator-controls'),field=find('operator-control-feedback');
  if(!liveControls||controlBusy||!dialog.open)return;
  const serial=controlOp;
  const draft={revision:liveControls.revision,pauseStarts:find('pause-agent-starts').checked,
    pausedChannels:Array.from(find('im-pause-list').querySelectorAll('input:checked'),input=>input.value)};
  controlBusy=true;button.disabled=true;
  try{
    await call(controlsEndpoint,draft,'PUT');
    if(serial===controlOp&&dialog.open)field.textContent='运行设置已保存。';
  }catch{if(serial===controlOp&&dialog.open)field.textContent='未确认保存，正在重新读取。';}
  finally{
    if(serial===controlOp){controlBusy=false;if(dialog.open)await newControlsView();}
  }
});
find('preferences-dialog').addEventListener('close',()=>{
  ++controlOp;controlBusy=false;liveControls=undefined;find('operator-control-feedback').textContent='';
});
const deviceEndpoint='/v1/runtime/devices/leases';
const pairingEndpoint='/v1/runtime/devices/pairing';
function clearPairing(){
  ++pairSerial;pairDraft=undefined;find('device-pair-review').hidden=true;
  find('device-pair-identity').textContent='';find('device-pair-status').textContent='';
  find('device-pair-inspect').disabled=false;find('device-pair-confirm').disabled=false;
}
find('device-pair-code').addEventListener('input',clearPairing);
find('device-pair-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const epoch=deviceEpoch,field=find('device-pair-status'),input=find('device-pair-code');
  if(!deviceOpen(epoch))return;
  clearPairing();const serial=pairSerial,code=input.value;
  const current=()=>deviceOpen(epoch)&&serial===pairSerial;
  if(!/^[0-9]{6}$/.test(code))return;
  find('device-pair-inspect').disabled=true;
  try{
    const {id,nodeId,fingerprint}=await call(pairingEndpoint+'/inspect',{code});
    if(!current())return;
    if(!/^[0-9a-f-]{36}$/.test(id)||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(nodeId)||
      !/^[0-9a-f]{12}$/.test(fingerprint))throw Error('invalid response');
    pairDraft={id,code,nodeId,fingerprint};
    find('device-pair-identity').textContent='设备 '+nodeId+'，指纹 '+fingerprint;
    find('device-pair-review').hidden=false;
  }catch{if(current())field.textContent='未找到可配对设备，或尝试过多。请核对设备上的六位码。';}
  finally{if(current())find('device-pair-inspect').disabled=false;}
});
find('device-pair-confirm').addEventListener('click',async()=>{
  const epoch=deviceEpoch,field=find('device-pair-status'),pending=pairDraft;
  if(!pending||!deviceOpen(epoch))return;
  clearPairing();const serial=pairSerial;
  find('device-pair-code').value='';
  const current=()=>deviceOpen(epoch)&&serial===pairSerial;
  try{
    const result=await call(pairingEndpoint+'/confirm',pending);
    if(result.confirmed!==true)throw Error('unconfirmed pairing');
    if(current())field.textContent='已确认设备。请在原设备上领取短期租约。';
  }catch{if(current())field.textContent='未确认配对。请先在原设备上核对，不要反复确认。';}
});
function clearDeviceGrant(){
  find('device-grant-value').textContent='';
  find('device-grant').hidden=true;
}
function clearDeviceTaskStatus(){
  ++deviceTaskRead;find('device-task-feedback').textContent='';
}
function clearDevices(){
  ++deviceEpoch;deviceBusy=false;clearDeviceGrant();clearDeviceTaskStatus();clearPairing();
  find('device-pair-code').value='';
  find('device-leases').replaceChildren();find('device-feedback').textContent='';
  find('device-node-id').value='';find('device-issue').disabled=false;
}
function deviceOpen(epoch){
  return epoch===deviceEpoch&&Boolean(features.operatorSettings?.deviceTunnel)&&
    find('preferences-dialog').open&&find('settings-connections').open;
}
async function readDeviceTaskStatus(epoch,lease){
  if(!deviceOpen(epoch))return;
  const id=taskId,request=++deviceTaskRead,field=find('device-task-feedback');
  if(!id||task?.id!==id){field.textContent='请先在工作台打开要查询的任务。';return;}
  const receiptLabels={accepted:'已接单',refused:'已拒绝'},phaseLabels={running:'执行中',succeeded:'成功',failed:'失败',cancelled:'已取消'};
  const same=()=>deviceOpen(epoch)&&request===deviceTaskRead&&id===taskId;
  field.textContent=lease.nodeId+'：正在查询当前任务…';
  try{
    const path=deviceEndpoint+'/'+encodeURIComponent(lease.nodeId)+'/'+encodeURIComponent(lease.leaseId)+'/tasks/'+encodeURIComponent(id);
    const report=await call(path);
    if(!same())return;
    const receipt=Object.hasOwn(receiptLabels,report.lastReceipt)?receiptLabels[report.lastReceipt]:'未收到';
    const phase=Object.hasOwn(phaseLabels,report.lastReportedState)?phaseLabels[report.lastReportedState]:'未知';
    const lastSeen=Number.isSafeInteger(report.lastSeen)&&report.lastSeen>=0&&report.lastSeen<=8640000000000000
      ?'；设备上次联系 '+new Date(report.lastSeen).toLocaleTimeString():'';
    field.textContent=lease.nodeId+'：命令回执 '+receipt+'；最后报告 '+phase+lastSeen+'。回执不代表启动，也不代表设备仍在线。';
  }catch{if(same())field.textContent=lease.nodeId+'：未能读取当前任务，或该设备没有关联此任务。设备任务结果未知；请在本机工作台核对。';}
}
async function readDeviceReadiness(epoch,lease){
  if(!deviceOpen(epoch))return;
  const id=taskId,request=++deviceTaskRead,field=find('device-task-feedback');
  if(!id||task?.id!==id){field.textContent='请先打开要核对的任务。';return;}
  const same=()=>deviceOpen(epoch)&&request===deviceTaskRead&&id===taskId;
  field.textContent='正在核对设备上的任务绑定…';
  try{
    const path=deviceEndpoint+'/'+encodeURIComponent(lease.nodeId)+'/'+encodeURIComponent(lease.leaseId)+'/tasks/'+encodeURIComponent(id)+'/readiness';
    const {readiness}=await call(path);
    if(!same())return;
    const label=readiness==='ready'?'刚报告此任务的本机绑定就绪；没有发送执行命令。':readiness==='not_ready'?
      '最近的报告未确认此任务可派发。请核对设备侧审批绑定。':'没有新鲜的就绪报告；曾连接不等于可执行。';
    field.textContent=lease.nodeId+'：'+label;
  }catch{if(same())field.textContent='暂时不能核对此任务的设备就绪状态。';}
}
async function loadDeviceLeases(epoch){
  if(!deviceOpen(epoch))return;
  const read=++deviceRead;
  try{
    const {devices}=await call(deviceEndpoint);
    if(!deviceOpen(epoch)||read!==deviceRead)return;
    const list=find('device-leases');list.replaceChildren();
    for(const lease of devices){
      const row=document.createElement('li');
      const readiness=lease.readiness;
      const status=readiness?.state==='ready'&&Number.isSafeInteger(readiness.count)&&readiness.count>0?
        '已报告 '+readiness.count+' 个就绪绑定':readiness?.state==='not_ready'?'最近没有就绪绑定':
        readiness?.state==='stale'?'就绪报告已过期':'执行就绪未确认';
      row.textContent=lease.nodeId+' · '+(lease.lastSeen===null?'尚未观察到连接':'曾连接')+
        ' · '+status+' · 到期 '+new Date(lease.expiresAt).toLocaleTimeString()+' ';
      const revoke=button('撤销 '+lease.nodeId,()=>{
        if(!deviceOpen(epoch)||deviceBusy)return;
        const confirm=button('确认撤销',async()=>{
          if(!deviceOpen(epoch)||deviceBusy)return;
          deviceBusy=true;confirm.disabled=true;clearDeviceGrant();clearDeviceTaskStatus();
          try{
            await call(deviceEndpoint+'/revoke',{nodeId:lease.nodeId,leaseId:lease.leaseId});
            if(deviceOpen(epoch))find('device-feedback').textContent='已撤销设备租约。';
          }catch{if(deviceOpen(epoch))find('device-feedback').textContent='撤销未确认，已重新读取租约。';}
          finally{if(deviceOpen(epoch)){deviceBusy=false;await loadDeviceLeases(epoch);}}
        });
        revoke.replaceWith(confirm);
        confirm.focus();
      });
      const observe=button('查看 '+lease.nodeId+' 的当前任务状态',()=>void readDeviceTaskStatus(epoch,lease));
      const ready=button('核对 '+lease.nodeId+' 的任务绑定',()=>void readDeviceReadiness(epoch,lease));
      const reconcile=button('只读补查 '+lease.nodeId,()=>{
        if(!deviceOpen(epoch)||deviceBusy)return;
        const id=taskId,field=find('device-task-feedback');
        if(!id||task?.id!==id){field.textContent='请先在工作台打开要补查的任务。';return;}
        const serial=++deviceTaskRead;
        const current=()=>deviceOpen(epoch)&&serial===deviceTaskRead&&task?.id===id;
        const requestId=crypto.randomUUID();
        const confirm=button('确认只读补查',async()=>{
          if(!current()||deviceBusy)return;
          confirm.disabled=true;
          try{
            await call(deviceEndpoint+'/commands',{
              nodeId:lease.nodeId,leaseId:lease.leaseId,taskId:id,kind:'TASK_OBSERVE',requestId});
            if(current())field.textContent='已请求设备补查。等设备上报后，点「查看」核对；不会重派任务。';
          }catch{if(current())field.textContent='补查请求未确认。可先点「查看」核对，也可用同一确认按钮重试。';}
          finally{if(current())confirm.disabled=false;}
        });
        field.textContent='只向该设备查询当前任务的本机状态，不启动或停止任务。';
        field.append(' ',confirm);confirm.focus();
      });
      row.append(observe,' ',ready,' ',reconcile,' ',revoke);list.append(row);
    }
    if(!list.childElementCount)list.textContent='没有有效租约。';
  }catch{if(deviceOpen(epoch)&&read===deviceRead)find('device-feedback').textContent='暂时无法读取设备租约。';}
}
find('device-grant-clear').addEventListener('click',clearDeviceGrant);
find('settings-connections').addEventListener('toggle',()=>{
  if(find('settings-connections').open)void loadDeviceLeases(deviceEpoch);
  else clearDevices();
});
find('preferences-dialog').addEventListener('close',clearDevices);
find('device-lease-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const epoch=deviceEpoch,field=find('device-feedback'),control=find('device-issue');
  if(!deviceOpen(epoch)||deviceBusy)return;
  const nodeId=find('device-node-id').value.trim();
  if(!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(nodeId)){field.textContent='请输入有效设备标识。';return;}
  deviceBusy=true;control.disabled=true;clearDeviceGrant();
  try{
    const grant=await call(deviceEndpoint,{nodeId});
    if(!deviceOpen(epoch))return;
    if(grant.nodeId!==nodeId||!/^[a-f0-9-]{36}$/.test(grant.leaseId)||!/^[a-f0-9]{64}$/.test(grant.token))
      throw Error('invalid device lease');
    // One-time view only; never saved in browser storage or copied automatically.
    find('device-grant-value').textContent=JSON.stringify({nodeId,leaseId:grant.leaseId,token:grant.token},null,2);
    find('device-grant').hidden=false;field.textContent='已签发短期租约。';
  }catch{if(deviceOpen(epoch))field.textContent='签发未确认，请先核对租约列表，不要重复签发。';}
  finally{if(deviceOpen(epoch)){deviceBusy=false;control.disabled=false;await loadDeviceLeases(epoch);}}
});
async function loadSpendSettings(epoch){
  const result=await call('/v1/runtime/tasks/spend-limit').catch(()=>null);
  if(epoch!==spendEpoch)return;
  spendConfig=result;
  find('spend-value').value=result?.limitCents==null?'':(result.limitCents/100).toFixed(2);
  find('spend-save').disabled=find('spend-value').disabled=!result;
  if(!result)find('spend-feedback').textContent='无法加载当前阈值，请关闭后重试。';
}
find('spend-settings').addEventListener('click',()=>{
  const dialog=find('spend-dialog');if(dialog.open)return;
  find('spend-save').disabled=find('spend-value').disabled=true;
  find('spend-feedback').textContent='';dialog.showModal();
  void loadSpendSettings(++spendEpoch);
});
find('spend-dialog').addEventListener('close',()=>{++spendEpoch;spendConfig=null;spendBusy=false;});
find('spend-form').addEventListener('submit',async event=>{
  event.preventDefault();if(!spendConfig||spendBusy)return;
  const epoch=spendEpoch,field=find('spend-feedback'),input=find('spend-value');
  const raw=input.value.trim(),parts=raw.match(/^([0-9]{1,6})(?:[.]([0-9]{1,2}))?$/);
  const limitCents=raw===''?null:parts?Number(parts[1])*100+Number((parts[2]??'').padEnd(2,'0')):0;
  if(limitCents!==null&&(limitCents<1||limitCents>10_000_000)){field.textContent='请输入 0.01 至 100000.00 美元，或留空。';return;}
  spendBusy=true;find('spend-save').disabled=input.disabled=true;
  try{
    const saved=await call('/v1/runtime/tasks/spend-limit',{revision:spendConfig.revision,limitCents},'PUT');
    if(epoch!==spendEpoch)return;
    spendConfig=saved; input.value=saved.limitCents==null?'':(saved.limitCents/100).toFixed(2);
    find('spend-save').disabled=input.disabled=false;field.textContent='已保存。';
  }catch{
    if(epoch!==spendEpoch)return;
    field.textContent='这次更新未确认，已重新读取设置。';
    await loadSpendSettings(epoch);
  }finally{if(epoch===spendEpoch)spendBusy=false;}
});
find('preferences-spend').addEventListener('click',()=>{
  find('preferences-dialog').close();
  find('spend-settings').click();
});
const memoryRoute=()=>'/v1/runtime/tasks/memories'+(find('memory-scope').value==='global'?'/global':'');
async function loadMemoryRules(epoch){
  const request=++memoryRead,route=memoryRoute(),list=find('memory-rules');
  list.replaceChildren();
  try{
    const {rules}=await call(route);
    if(epoch!==preferencesEpoch||request!==memoryRead||route!==memoryRoute())return;
    for(const rule of rules){
      const item=document.createElement('li');item.textContent=rule.body+' ';
      item.append(button('删除',async()=>{
        if(epoch!==preferencesEpoch||route!==memoryRoute())return;
        try{await call(route+'/'+rule.id+'/remove',{});if(route===memoryRoute())await loadMemoryRules(epoch);}
        catch{if(epoch===preferencesEpoch&&route===memoryRoute())find('memory-feedback').textContent='未能删除这条规则。';}
      }));
      list.append(item);
    }
  }catch{if(epoch===preferencesEpoch&&request===memoryRead)find('memory-feedback').textContent='暂时无法读取规则。';}
}
find('memory-scope').addEventListener('change',()=>{
  find('memory-feedback').textContent='';find('memory-text').value='';
  if(features.memories)void loadMemoryRules(preferencesEpoch);
});
find('memory-add').addEventListener('click',async()=>{
  const epoch=preferencesEpoch,control=find('memory-add'),input=find('memory-text'),scope=find('memory-scope'),
    feedback=find('memory-feedback'),route=memoryRoute();
  if(control.disabled||!features.memories||!input.value.trim())return;
  control.disabled=scope.disabled=true;feedback.textContent='';
  try{
    await call(route,{body:input.value});
    if(epoch!==preferencesEpoch)return;
    input.value='';await loadMemoryRules(epoch);
  }catch{if(epoch===preferencesEpoch)feedback.textContent='未能添加：规则不能重复，每个范围最多 4 条，每条最多 512 字节。';}
  finally{if(epoch===preferencesEpoch)control.disabled=scope.disabled=false;}
});
find('preferences-open').addEventListener('click',()=>{
  if(!ownerPreferences)return;
  find('preferences-status').textContent='更改后自动保存。';showPreferences().showModal();void loadDeviceLeases(deviceEpoch);void newControlsView();
  find('memory-settings').hidden=!features.memories;
  if(features.memories)void loadMemoryRules(preferencesEpoch);
});
find('preferences-dialog').addEventListener('change',async event=>{
  if(!ownerPreferences||preferencesBusy||!['preferences-mode','preferences-pane'].includes(event.target.id))return;
  const epoch=preferencesEpoch,field=find('preferences-status');
  const update={revision:ownerPreferences.revision,mode:find('preferences-mode').value,pane:find('preferences-pane').value};
  preferencesBusy=true;showPreferences();
  find('preferences-mode').value=update.mode;find('preferences-pane').value=update.pane;
  field.textContent='正在保存…';
  try{
    const result=await call('/v1/runtime/tasks/preferences',update,'PUT');
    if(epoch!==preferencesEpoch)return;
    ownerPreferences=result.preferences;field.textContent='已保存。';
    find('task-mode').value=ownerPreferences.mode;
    selectCanvas(ownerPreferences.pane);
  }catch{
    // On ambiguity reload authoritative settings without silently overwriting a newer browser session.
    if(epoch!==preferencesEpoch)return;
    const current=await call('/v1/runtime/tasks/preferences').catch(()=>null);
    if(epoch!==preferencesEpoch)return;
    if(current)ownerPreferences=current.preferences;
    field.textContent='未确认保存，已显示当前设置。';
  }finally{if(epoch===preferencesEpoch){preferencesBusy=false;showPreferences();}}
});
const resultTask=()=>/^#rundo-result=([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(location.hash)?.[1];
const resultButton=find('feishu-result-file'),resultNote=find('feishu-result-note');
resultButton.addEventListener('click',async()=>{
  const requested=resultTask(),key=token,epoch=cycle;
  if(!requested||!key||resultButton.hidden||resultButton.disabled)return;
  resultButton.disabled=true;resultNote.textContent='正在核对任务权限…';
  try{
    // The UUID grants nothing. Fetch only from this origin, with the current tab's verified owner credential.
    const response=await fetch('/v1/runtime/tasks/'+requested+'/feishu-result',{method:'GET',mode:'same-origin',
      redirect:'error',cache:'no-store',credentials:'omit',headers:{authorization:auth+key}});
    if(!response.ok||response.headers.get('content-type')?.split(';')[0]!=='text/plain')throw Error();
    const file=await response.blob();
    if(!file.size||file.size>32000||key!==token||epoch!==cycle||resultTask()!==requested)throw Error();
    const url=URL.createObjectURL(file),link=document.createElement('a');
    try{link.href=url;link.download='rundo-result.txt';document.body.append(link);link.click();}
    finally{link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
    resultNote.textContent='已准备纯文本下载。';
  }catch{if(key===token&&epoch===cycle)resultNote.textContent='没有可下载的输出，或当前账号无权访问。';}
  finally{resultButton.disabled=false;}
});
find('connect').addEventListener('submit',async event=>{
  event.preventDefault();
  resultButton.hidden=true;resultNote.textContent='';
  const value=find('token').value;
  if(!/^[a-f0-9]{64}$/.test(value)){status.textContent='请输入有效的本机令牌。';return;}
  ++preferencesEpoch;preferencesBusy=false;ownerPreferences=null;clearDevices();
  find('memory-settings').hidden=true;find('memory-text').value='';find('memory-feedback').textContent='';
  find('memory-rules').replaceChildren();find('memory-add').disabled=false;
  find('memory-scope').value='workspace';find('memory-scope').disabled=false;
  const prefs=find('preferences-dialog');if(prefs.open)prefs.close();
  find('preferences-open').hidden=true;clearInbox();closeCapsules();capsuleItems=[];renderCapsules();find('capsule-controls').hidden=true;token=value;find('token').value='';submit.hidden=true;draft=undefined;choose('');
  const ownCycle=cycle;
  status.textContent='正在验证本机令牌。';
  try{
    const config=await call('/v1/runtime/tasks/features');
    if(cycle!==ownCycle)return;
    features=config;showExecutionAvailability(features.executionAvailability);find('capsule-controls').hidden=!features.contextCapsules;
    find('orchestrate-option').disabled=!features.orchestration;find('canvas-tab-artifacts').hidden=!features.artifacts;selectCanvas('session');
    find('task-mode').value='direct';
    if(features.preferences){
      const stored=await call('/v1/runtime/tasks/preferences').catch(()=>null);
      if(cycle!==ownCycle)return;
      ownerPreferences=stored?.preferences??null;
      if(ownerPreferences){
        const fields=showPreferences();
        find('task-mode').value=fields.querySelector('#preferences-mode').value;
        selectCanvas(fields.querySelector('#preferences-pane').value);
        find('preferences-open').hidden=false;
      }
    }
    submit.hidden=false;status.textContent='已连接';startInbox();
    resultButton.hidden=!resultTask();
    // Deep links only pick a task after this browser authenticated. They contain no credential.
    const linked=/^#rundo-task=([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(location.hash)?.[1];
    if(linked){
      const key=token;
      try{
        const {task:linkedTask}=await call('/v1/runtime/tasks/'+linked);
        if(cycle===ownCycle&&token===key&&linkedTask?.id===linked&&linkedTask.rollbackReview===true)choose(linked);
      }catch{/* Leave the workbench available without disclosing an unavailable task. */}
    }
  }catch{if(cycle===ownCycle){token='';status.textContent='未能连接，请核对令牌。';}}
});
submit.addEventListener('submit',async event=>{
  event.preventDefault();
  if(submitting)return;
  const ownCycle=cycle,prompt=find('prompt'),button=find('submit-button');
  // Keep the receipt key for unchanged text after a lost response; a retry must not create another task.
  const mode=find('task-mode').value;
  const capsules=capsuleItems.map(item=>({taskId:item.taskId,artifactId:item.id,sha256:item.sha256}));
  if(draft?.text!==prompt.value||draft?.mode!==mode||JSON.stringify(draft?.capsules??[])!==JSON.stringify(capsules))
    draft={messageId:crypto.randomUUID(),text:prompt.value,mode,...(capsules.length&&{capsules})};
  submitting=true;button.disabled=true;
  try{
    const added=await call('/v1/runtime/tasks',draft);
    if(cycle!==ownCycle)return;
    resetWorkerEvidence();task=added.task;remoteReceipt=approvalNotice=undefined;taskId=task.id;cursor=0;currentRead=draft=followDraft=undefined;followups=[];followLimit=undefined;nodes=[];plan=null;planSteps=[];planDirty=false;planKey='';artifactItems=[];artifactKey='';selectedArtifact=null;++artifactView;clearNotes();clearDiff();timelineItems=[];toolSummary=[];prompt.value='';closeCapsules();capsuleItems=[];renderCapsules();if(ownerPreferences)selectCanvas(ownerPreferences.pane);output.textContent='';
    ++executionSerial;showExecutionAvailability(added.executionAvailability);
    status.textContent=added.executionAvailability==='no_executor'?'已接收。提交时没有可用执行节点。':
      added.executionAvailability==='unknown'?'已接收，执行端暂时无法确认。':'已连接';
    render();watch();
  }catch{if(cycle===ownCycle)status.textContent='无法提交，请核对令牌与任务内容。';}
  finally{submitting=false;button.disabled=false;}
});
find('artifact-import').addEventListener('submit',async event=>{
  event.preventDefault();
  if(artifactPending||!taskId)return;
  const own=taskId,field=find('artifact-path'),submitArtifact=find('artifact-submit');
  artifactPending=true;submitArtifact.disabled=true;
  try{
    await call('/v1/runtime/tasks/'+own+'/artifacts',{relativePath:field.value});
    if(own!==taskId)return;
    field.value='';status.textContent='已导入文本产物。';watch();
  }catch{if(own===taskId)status.textContent='无法导入此文件，请检查已登记的工作区路径。';}
  finally{artifactPending=false;submitArtifact.disabled=false;}
});
find('note-capture').addEventListener('pointerdown',event=>event.preventDefault());
find('note-capture').addEventListener('click',()=>{
  const anchor=find('artifact-preview').firstChild,selection=window.getSelection();
  if(!selectedArtifact||!anchor||!selection||selection.rangeCount!==1)return;
  const range=selection.getRangeAt(0);
  if(range.startContainer!==anchor||range.endContainer!==anchor||
    range.endOffset-range.startOffset>1600||!range.toString().trim()){
    status.textContent='请选择报告中的 1 到 1600 个字符。';return;
  }
  const {startOffset:start,endOffset:end}=range;
  noteSelection={start,end};find('note-quote').textContent=selectedArtifact.text.slice(start,end);
  find('note-form').hidden=false;find('note-comment').focus();
});
find('note-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if(notePending||!taskId||!selectedArtifact||!noteSelection)return;
  const own=taskId,version=artifactView,field=find('note-comment'),save=find('note-save');
  const {start,end}=noteSelection,sha256=selectedArtifact.sha256,comment=field.value.trim();
  if(!comment)return;
  if(!noteDraft||noteDraft.start!==start||noteDraft.end!==end||noteDraft.comment!==comment)
    noteDraft={id:crypto.randomUUID(),sha256,start,end,comment};
  const current=noteDraft,route='/v1/runtime/tasks/'+own+'/artifacts/'+selectedArtifact.id+'/notes';
  notePending=true;save.disabled=true;
  try{
    const {item}=await call(route,current);
    if(own!==taskId||version!==artifactView)return;
    if(!notes.some(note=>note.id===item.id))notes=[...notes,item].sort((a,b)=>a.start-b.start||a.end-b.end||a.id.localeCompare(b.id));
    if(field.value.trim()===comment&&noteSelection?.start===start&&noteSelection?.end===end){
      noteDraft=noteSelection=null;field.value='';find('note-form').hidden=true;
    }
    renderArtifacts();status.textContent='批注已保存，仅你可见。';
  }catch{if(own===taskId&&version===artifactView)status.textContent='未确认批注已保存；可以重试同一条批注。';}
  finally{notePending=false;save.disabled=false;}
});
find('plan-add').addEventListener('click',()=>{
  if(planBusy||planSteps.length>=8)return;
  planSteps.push({id:crypto.randomUUID(),text:'',enabled:true});markPlan();renderPlan();
});
async function changePlan(confirm){
  if(planBusy||!taskId||(confirm&&(!plan||planDirty)))return;
  const own=taskId;
  planBusy=true;renderPlan();
  try{
    const data=confirm?await call('/v1/runtime/tasks/'+own+'/plan/confirm',{revision:plan.revision,digest:plan.digest}):
      await call('/v1/runtime/tasks/'+own+'/plan',{revision:plan?.revision??0,steps:planSteps},'PUT');
    if(own!==taskId)return;
    plan=data.plan;planSteps=plan.steps.map(step=>({...step}));planDirty=false;planKey='';
    status.textContent=confirm?'已确认计划；子任务等待单独审批。':'计划已保存。';
    render();watch();
  }catch{if(own===taskId)status.textContent='计划没有确认，请检查步骤或重新读取。';}
  finally{planBusy=false;if(task)renderPlan();}
}
find('plan-save').addEventListener('click',()=>changePlan(false));
find('plan-confirm').addEventListener('click',()=>changePlan(true));
find('plan-scope-assess').addEventListener('click',async()=>{
  if(planBusy||!taskId||plan?.state!=='confirmed'||plan.scopeAssessment!=='available')return;
  const own=taskId,revision=plan.revision,digest=plan.digest;
  planBusy=true;renderPlan();
  try{
    const {assessment}=await call('/v1/runtime/tasks/'+own+'/plan/scope-review',
      {revision,digest,assessment:'scope-increased',action:'record-for-review-only'});
    if(own!==taskId||plan?.revision!==revision||plan.digest!==digest)return;
    if(assessment.state==='recorded'&&assessment.revision===revision&&assessment.digest===digest)plan={...plan,scopeAssessment:'recorded'};
  }catch{if(own===taskId)status.textContent='未确认标记已保存；请先重新查看计划。';}
  finally{planBusy=false;if(task)renderPlan();}
});
followForm.addEventListener('submit',async event=>{
  event.preventDefault();
  if(followSubmitting||!taskId)return;
  const own=taskId,field=find('followup-text'),mode=find('followup-mode').value,button=find('followup-submit');
  if(followDraft?.text!==field.value||followDraft?.mode!==mode)followDraft={requestId:crypto.randomUUID(),text:field.value,mode};
  followSubmitting=true;button.disabled=true;
  try{
    await call('/v1/runtime/tasks/'+own+'/followups',followDraft);
    if(own!==taskId)return;
    followDraft=undefined;field.value='';status.textContent='后续消息等待单独审批。';watch();
  }catch{if(own===taskId)status.textContent='后续消息未确认，请查看任务状态。';}
  finally{followSubmitting=false;button.disabled=false;}
});
async function act(name,body){
  if(!taskId)return;
  const ownCycle=cycle;
  try{await call('/v1/runtime/tasks/'+taskId+'/'+name,body);if(cycle===ownCycle)watch();}
  catch{if(cycle===ownCycle)status.textContent='未确认这次操作，请查看最新状态。';}
}
approve.addEventListener('click',event=>task?.approval&&
  (task.acpSelection?.permission!=='full'||event.isTrusted)&&act('approval',{approvalId:task.approval.id,
    actionDigest:task.approval.actionDigest,decision:'approve',...(task.acpSelection?.permission==='full'?{confirmAccess:'full'}:{})}));
cancel.addEventListener('click',()=>act('cancel',{}));
find('read-approve').addEventListener('click',()=>currentRead&&act('read-approval',{id:currentRead.id,decision:'approve'}));
find('read-reject').addEventListener('click',()=>currentRead&&act('read-approval',{id:currentRead.id,decision:'reject'}));
`.trim();
