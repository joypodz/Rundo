import {openManualHandoffJs} from '../runtime/manual-handoff.ts';
import {mountRollbackReviewJs} from '../runtime/rollback-review.ts';
import {answerRundoQuestion} from './guide.ts';

/** The chat shell is shared by the demo and the production owner UI. Only the server chooses the adapter. */
export type ChatSurface=Readonly<{
  modelChat?:boolean;assetBase:string;workspacePath:string;taskPath:string;listPath:string;authorizationPrefix:string;runtimeDetails:boolean;
  badge:string;tokenLabel:string;connectionLabel:string;note:string;executorName:string;executorStatus:string;
  source?:Readonly<{channel:string;installation:string;thread:string}>;
}>;
export const runtimeChatSurface:ChatSurface=Object.freeze({
  assetBase:'/assets/chat',workspacePath:'/',taskPath:'/v1/runtime/tasks',listPath:'/v1/runtime/tasks',
  authorizationPrefix:'Bearer rundo-owner-',runtimeDetails:true,badge:'实际运行',tokenLabel:'本机运行令牌',
  connectionLabel:'本机运行端',note:'本机问答只提供任务状态和操作说明，未连接通用对话模型。',
  executorName:'查看接入',executorStatus:'打开后可核对已登记的接入。',
});
export function agentChatHtml(surface:ChatSurface){
  const base=surface.assetBase;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Rundo 聊天</title><link rel="stylesheet" href="${base}.css"><script src="${base}.js" defer></script></head>
<body><aside class="rail"><a class="brand" href="/chat"><span aria-hidden="true">R</span> Rundo</a>
<button id="chat-new" class="new" type="button" disabled>＋ 新对话</button>
<details id="chat-history" open><summary>最近任务</summary><ol id="chat-recent"></ol></details>
<a class="workspace-link" href="${surface.workspacePath}" target="_blank" rel="noopener">打开工作台 ↗</a></aside>
<main><header><div><strong>Agent 聊天</strong> <span class="tag">${surface.badge}</span></div>
<button id="chat-lock" type="button" hidden>断开连接</button></header>
<div class="flow"><section id="chat-welcome">
<div class="mark" aria-hidden="true">R</div><h1>先聊一聊，或交给 Agent 执行</h1>
<p>「本机问答」只查任务状态、解释 Rundo 用法，不调用 Agent。「交给 Agent」才会创建任务，等你批准后执行。</p>
</section>
<form id="chat-connect" autocomplete="off"><label for="chat-token">${surface.tokenLabel}</label>
<div class="field"><input id="chat-token" type="password" required minlength="64" maxlength="64" autocomplete="off"><button>连接</button></div></form>
<section id="chat-thread" aria-label="对话与回复" hidden></section>
</div>
<div class="dock"><p id="chat-status" role="status">请先连接${surface.connectionLabel}。</p>
<section id="chat-acceptance" aria-label="临时 Codex 验收" hidden>
<button id="chat-acceptance-check" type="button">检查 Codex 接入</button>
<p id="chat-acceptance-result" role="status"></p></section>
<section id="chat-recovery" aria-label="未确认的委派" hidden><button id="chat-recover" type="button">核对上次委派</button> <button id="chat-forget" type="button">停止核对</button></section>
<form id="chat-form" autocomplete="off" hidden><label class="sr" for="chat-message">提问或填写任务</label>
<textarea id="chat-message" required maxlength="12000" rows="2" placeholder="例如：现在有几个任务在跑？"></textarea>
<div class="composer-capsules" aria-label="任务权限与执行体">
<details id="chat-permission-pill" class="capsule"><summary>权限 · 启动前审批</summary><div class="capsule-panel">
<strong>启动前审批 · 当前策略</strong><p>任务须经你批准才启动。Rundo 不会把工作区白名单当作操作系统沙盒。</p>
<p class="muted">自动编辑和完全访问未开放；当前不能独立保证所有写入和终端命令逐项受控。</p></div></details>
<details id="chat-executor-pill" class="capsule"><summary>执行体 · <span id="chat-executor-name">${surface.executorName}</span></summary><div class="capsule-panel">
<p id="chat-executor-status" role="status">${surface.executorStatus}</p>
<button id="chat-executor-check" type="button" hidden>检查已登记 Agent</button>
<section id="chat-acp" aria-label="本次委派的模型" hidden>
<button id="chat-acp-default" type="button" aria-pressed="true">使用 Agent 默认设置</button>
<button id="chat-acp-probe" type="button">读取可选模型</button>
<p id="chat-acp-status" role="status"></p>
<div id="chat-acp-models" class="acp-models" role="group" aria-label="Agent 与模型"></div>
<div id="chat-acp-efforts" class="acp-efforts" role="group" aria-label="该模型的推理程度" hidden></div>
</section>
<p id="chat-executor-model" class="muted">${surface.runtimeDetails?'仅显示原生上报的选项，不猜测模型或推理档位。':''}</p></div></details>
</div>
<section id="chat-model-panel" hidden><button type="button" id="chat-model-mode" aria-pressed="false"></button>
<p id="chat-model-notice" class="note"></p></section>
<div class="tools"><span id="chat-enter-hint">Enter 本机问答 · Shift + Enter 换行</span><div class="send-actions">
<button type="submit" id="chat-send">发送 · 本机问答<span aria-hidden="true"> ↑</span></button>
<button type="submit" id="chat-delegate">交给 Agent</button></div></div></form>
<p class="note">${surface.modelChat?'普通问答和模型聊天均不会创建任务；只在选择模型聊天后才会向模型发送问题。':surface.note}</p></div></main>
</body></html>`;
}

export const agentChatCss=`
:root{color-scheme:light;--ink:#242436;--sub:#5e5b70;--line:#e7e3ec;--paper:#fbfafc;--purple:#594286;--shadow:0 12px 36px #33245212}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;min-height:100dvh;display:grid;grid-template-columns:238px minmax(0,1fr);background:var(--paper);color:var(--ink);font:15px/1.55 system-ui,sans-serif}
button,input,textarea{font:inherit}button,a,input,textarea,summary{outline-offset:4px}button{border:1px solid var(--line);border-radius:10px;padding:7px 13px;background:white;color:var(--ink);cursor:pointer}button:disabled{opacity:.48;cursor:default}a{color:inherit}
.rail{position:sticky;top:0;height:100dvh;display:flex;flex-direction:column;gap:18px;padding:23px 16px;background:#f0edf5;border-right:1px solid var(--line);min-width:0}
.brand{display:flex;gap:9px;align-items:center;font-weight:750;text-decoration:none;padding:0 6px;font-size:20px}.brand span,.mark{display:grid;place-items:center;width:31px;height:31px;background:#503d75;color:#fff;border-radius:11px;font-weight:750}.rail .new{background:#fff;text-align:left}
.rail details{overflow:auto;min-height:0;color:var(--sub)}.rail summary{cursor:pointer;padding:4px}.rail ol{padding:0;margin:8px 0;list-style:none}.rail li button{width:100%;border:0;background:transparent;text-align:left;white-space:normal;overflow-wrap:anywhere}.rail button:hover:not(:disabled){background:#e9e2f2}.rail button[aria-current=true]{background:#e6dbf0;font-weight:650}.workspace-link{margin-top:auto;color:var(--purple);padding:7px;text-underline-offset:3px}
main{min-width:0;min-height:100dvh;display:flex;flex-direction:column}main>header{display:flex;justify-content:space-between;align-items:center;min-height:65px;border-bottom:1px solid var(--line);padding:10px clamp(15px,4vw,48px)}
.tag{display:inline-block;color:var(--purple);background:#efe9f8;border-radius:999px;font-size:12px;padding:2px 8px;margin-left:5px}.flow,.dock{width:min(780px,100%);margin-inline:auto;padding-inline:clamp(14px,4vw,32px)}.flow{flex:1}
#chat-welcome{text-align:center;margin:clamp(38px,10vh,115px) auto 24px;max-width:520px}#chat-welcome h1{font-size:clamp(24px,4vw,34px);letter-spacing:-.035em;margin:18px 0 8px}#chat-welcome p{color:var(--sub);margin:0}.mark{margin:auto;width:50px;height:50px;border-radius:16px;font-size:26px}
#chat-connect{max-width:420px;margin:24px auto 40px;color:var(--sub)}.field{display:flex;gap:8px;margin-top:7px}.field input{min-width:0;flex:1;background:white;border:1px solid var(--line);border-radius:10px;padding:9px 12px}
.field button,#chat-send,.codex-dev #chat-delegate{background:var(--purple);color:white;border-color:var(--purple)}
.codex-dev #chat-send:not(.model-send){background:white;color:var(--ink);border-color:var(--line);order:-1}
#chat-thread{padding-block:20px}.exchange{display:grid;gap:12px;margin:14px 0 27px;min-width:0}.bubble{max-width:min(92%,700px);min-width:0;border-radius:16px;padding:10px 15px;overflow-wrap:anywhere}.you{justify-self:end;background:#ebe3f6}.agent{justify-self:start;background:white;border:1px solid var(--line)}.bubble strong{font-size:12px;color:var(--sub)}.bubble p,.bubble pre{margin:3px 0;white-space:pre-wrap;overflow-wrap:anywhere}.bubble pre{font:inherit}
.exchange details{margin:8px 0}.exchange details pre{padding:8px;background:var(--paper);border-radius:8px}.exchange .actions{display:flex;flex-wrap:wrap;gap:7px;margin-top:8px}
.dock{position:sticky;bottom:0;background:var(--paper);padding-bottom:8px}#chat-form{padding:10px 12px 8px;background:white;border:1px solid #d8cee8;border-radius:17px;box-shadow:var(--shadow)}#chat-form:focus-within{border-color:var(--purple)}
#chat-message{display:block;width:100%;min-height:52px;max-height:35vh;border:0;resize:vertical;background:white;color:inherit;padding:4px;outline:none}.tools{display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--sub);font-size:12px}
.send-actions{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}.send-actions button{white-space:nowrap}
.composer-capsules{display:flex;flex-wrap:wrap;gap:7px;margin:5px 0 8px}.capsule{position:relative;max-width:100%}.capsule summary{list-style:none;cursor:pointer;padding:4px 9px;border-radius:999px;border:1px solid var(--line);color:var(--sub);font-size:12px;overflow-wrap:anywhere}.capsule summary::after{content:' ‹';display:inline-block;transform:rotate(-90deg);padding:0 1px}.capsule summary::-webkit-details-marker{display:none}.capsule[open] summary{background:#efe9f8;color:var(--purple)}.capsule-panel{position:absolute;bottom:calc(100% + 8px);left:0;width:min(280px,75vw);background:white;border:1px solid var(--line);border-radius:12px;padding:12px;box-shadow:var(--shadow);font-size:13px;z-index:2;overflow-wrap:anywhere}.capsule-panel p{margin:5px 0}.capsule-panel .muted{color:var(--sub)}
#chat-executor-pill .capsule-panel{max-height:min(64dvh,31rem);overflow-y:auto}#chat-acp{border-top:1px solid var(--line);margin-top:8px;padding-top:8px}#chat-acp button{font-size:13px;white-space:normal;overflow-wrap:anywhere}#chat-acp button[aria-pressed=true]{border-color:var(--purple);color:var(--purple);background:#efe9f8}.acp-models{display:grid;gap:3px}.acp-models button{text-align:left}.acp-efforts{border-top:1px solid var(--line);padding-top:8px;margin-top:8px;display:flex;gap:4px;flex-wrap:wrap}.acp-efforts button{flex:1;padding:4px 7px}
@media(max-width:520px){.capsule-panel{position:static;margin:5px 0;width:min(280px,calc(100vw - 60px));box-shadow:none}}
#chat-status,#chat-acceptance-result,.note{color:var(--sub);font-size:13px;margin:6px 0}.note{text-align:center}.sr{position:absolute;width:1px;height:1px;padding:0;clip-path:inset(50%);overflow:hidden;white-space:nowrap}
@media(max-width:690px){body{display:block}.rail{height:auto;position:static;display:grid;grid-template-columns:1fr auto;gap:7px;padding:9px 13px;border-right:0;border-bottom:1px solid var(--line)}.rail details{grid-column:1;max-height:130px}.rail .workspace-link{align-self:center;margin:0;padding:0;text-align:right}main{min-height:calc(100dvh - 118px)}main>header{min-height:46px}#chat-welcome{margin-top:36px}.note{font-size:12px}}
`;

/** Only wire IDs (not display captions) identify what the owner is approving. */
export const acpSelectionReviewJs=String.raw`function acpSelectionReview(value){
  if(value===undefined)return '';
  const key=s=>typeof s==='string'&&s.length>0&&s.length<=128&&/^[A-Za-z0-9_][A-Za-z0-9_.:@-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.:@-]*)*$/.test(s);
  const pair=p=>p&&key(p.configId)&&key(p.value);
  if(value?.v!==1||typeof value.configurationRevision!=='string'||!/^[a-f0-9]{64}$/.test(value.configurationRevision)||
    !pair(value.model)||(value.effort!==undefined&&(!pair(value.effort)||value.effort.configId===value.model.configId)))return null;
  const setting=p=>p.configId+' = '+p.value;
  return '已固定模型：'+setting(value.model)+'；推理程度：'+(value.effort?setting(value.effort):'Agent 默认')+'。';
}`;

/** The catalogue and the owner's choice live only in this page. Closing the popover or seeing a new
 * catalogue must not cause an unacknowledged submission to change model on retry. */
export const mountAcpChooserJs=String.raw`function mountAcpChooser(el,request,capture,active,editable,finish){
  let catalog,choice,defaultChosen=false,enabled=false,ticket=0,busy=false;
  const key=s=>typeof s==='string'&&s.length>0&&s.length<=128&&/^[A-Za-z0-9_][A-Za-z0-9_.:@-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.:@-]*)*$/.test(s);
  const caption=s=>typeof s==='string'&&s.length>0&&s.length<=100&&s.trim()===s&&!/[\p{C}\p{Zl}\p{Zp}]/u.test(s);
  const pair=p=>p&&key(p.configId)&&key(p.value);
  const eq=(a,b)=>a&&b&&a.configId===b.configId&&a.value===b.value;
  const ids=p=>({configId:p.configId,value:p.value});
  function group(list){
    return Array.isArray(list)&&list.length<=48&&list.every(row=>pair(row)&&caption(row.name)&&typeof row.current==='boolean')&&
      list.every(row=>row.configId===list[0].configId)&&new Set(list.map(row=>row.value)).size===list.length;
  }
  function valid(c){
    return c&&typeof c.catalogId==='string'&&/^[a-f0-9]{64}$/.test(c.catalogId)&&Number.isSafeInteger(c.expiresAt)&&
      c.expiresAt>Date.now()&&caption(c.agentLabel)&&group(c.models)&&group(c.efforts)&&(!c.efforts.length||
      (pair(c.effortModel)&&c.models.some(m=>m.current&&eq(m,c.effortModel))&&c.efforts[0].configId!==c.effortModel.configId));
  }
  const status=text=>{el('acp-status').textContent=text;};
  const mayEdit=()=>enabled&&!busy&&editable();
  function button(parent,label,pressed,onClick){
    const node=document.createElement('button');node.type='button';node.textContent=label;
    node.setAttribute('aria-pressed',String(pressed));node.disabled=!mayEdit();
    const version=ticket,source=catalog;
    node.addEventListener('click',()=>{
      if(!mayEdit()||version!==ticket||source!==catalog||!active(capture())||!parent.contains(node))return;
      if(!source||source.expiresAt<=Date.now()){catalog=undefined;render();status('选项已过期，请重新读取并选择。');return;}
      onClick();
    });
    parent.append(node);
  }
  function select(model,effort){
    choice={wire:{catalogId:catalog.catalogId,model:ids(model),...(effort?{effort:ids(effort)}:{})},
      expiresAt:catalog.expiresAt,label:catalog.agentLabel+' · '+model.name+(effort?' · '+effort.name:'')};
    updateName();render();status('已选择 '+choice.label+'；仅用于你接下来明确委派的任务。');
  }
  function updateName(){if(choice||defaultChosen)el('executor-name').textContent=choice?.label??'Agent 默认';}
  function render(){
    const models=el('acp-models'),efforts=el('acp-efforts');
    models.replaceChildren();efforts.replaceChildren();efforts.hidden=true;
    el('acp').hidden=!enabled&&!choice;el('acp-probe').hidden=!enabled;el('acp-probe').disabled=!mayEdit();
    el('acp-default').disabled=!editable()||busy;el('acp-default').setAttribute('aria-pressed',String(!choice));
    if(!enabled||!catalog||catalog.expiresAt<=Date.now())return;
    const current=choice?.wire.catalogId===catalog.catalogId?choice.wire:undefined;
    for(const model of catalog.models){
      button(models,catalog.agentLabel+' · '+model.name,Boolean(eq(current?.model,model)),()=>{
        select(model);if(!(catalog.efforts.length&&eq(catalog.effortModel,model)))finish();
        else el('acp-efforts').querySelector('button')?.focus();
      });
    }
    if(current&&catalog.efforts.length&&eq(current.model,catalog.effortModel)){
      efforts.hidden=false;
      for(const effort of catalog.efforts)button(efforts,effort.name,Boolean(eq(current.effort,effort)),()=>{
        select(catalog.models.find(m=>eq(m,current.model)),effort);finish();
      });
    }
  }
  el('acp-probe').addEventListener('click',async()=>{
    const view=capture();if(!active(view)||!mayEdit())return;
    const mine=++ticket;busy=true;catalog=undefined;if(choice)choice.needsPick=true;render();status('正在读取 Agent 上报的模型；不发送任务…');
    try{
      const result=await request(view.session);
      if(mine!==ticket||!active(view))return;
      if(!valid(result))throw Error('invalid catalogue');
      catalog=result;
      status(!result.models.length?'Agent 没有上报可选模型。':choice?'请点选模型以使用这次读取的选项。':'请选择模型，或保留 Agent 默认设置。');
    }catch{if(mine===ticket&&active(view))status('未取得有效选项。不会替你更改模型或提交任务。');}
    finally{if(mine===ticket&&active(view)){busy=false;render();}}
  });
  el('acp-default').addEventListener('click',()=>{
    if(!active(capture())||!editable()||busy||(!enabled&&!choice))return;
    choice=undefined;defaultChosen=true;updateName();render();finish();
  });
  return {
    name:updateName,
    invalidate(){if(choice)choice.needsPick=true;catalog=undefined;render();},
    availability(value){enabled=value===true&&!capture().session?.fake;if(!enabled){catalog=undefined;if(choice)choice.needsPick=true;}render();},
    close(){++ticket;enabled=false;busy=false;status('');render();updateName();},
    reset(){catalog=choice=undefined;++ticket;defaultChosen=enabled=busy=false;},
    sync:render,
    read(){
      if(!choice)return undefined;
      // Never degrade an expired pin to a freely routed task.
      if(choice.needsPick||choice.expiresAt<=Date.now())throw Error('expired catalogue');
      return choice.wire;
    },
  };
}`;

export function agentChatScript(config:ChatSurface){
  return `'use strict';\nconst surface=${JSON.stringify(config)};\nconst production=surface.runtimeDetails;\nconst acpSelectionReview=(${acpSelectionReviewJs});\nconst mountAcpChooser=(${mountAcpChooserJs});\nconst localReply=(${answerRundoQuestion.toString()});\nconst mountRollbackReview=(${mountRollbackReviewJs});\nconst openManualHandoff=(${openManualHandoffJs});\n`+String.raw`
const $=id=>document.getElementById('chat-'+id);
const tasks=surface.taskPath,listPath=surface.listPath;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const digest=/^[a-f0-9]{64}$/;
const devKey='rundo:loopback-dev-session';
function tabDevToken(value){
  try{if(value===undefined)return sessionStorage.getItem(devKey);
    if(value===null)sessionStorage.removeItem(devKey);else sessionStorage.setItem(devKey,value);
  }catch{}
}
const pendingKey='rundo:loopback-dev-pending';
let pendingId,checking=false;
function tabPending(value){
  try{if(value===undefined)return sessionStorage.getItem(pendingKey);
    if(value===null)sessionStorage.removeItem(pendingKey);else sessionStorage.setItem(pendingKey,value);
  }catch{}
}
function clearPending(){pendingId=undefined;tabPending(null);}
const runningStates=new Set(['queued','submitting','running','cancel_requested']);
const labels={queued:'已接单',submitting:'等待启动确认',running:'执行中',cancel_requested:'等待停止确认',succeeded:'已完成',failed:'未完成',cancelled:'已取消'};
const statusText={queued:'任务已保存，等待执行。',submitting:'任务已交给执行端，正在等确认，不必重新发送。',running:'Agent 正在后台处理，你可以发新的任务。',cancel_requested:'已请求取消，正在等待执行端确认。',succeeded:'任务已完成。',failed:'本次任务未能完成，可在工作台查看。',cancelled:'任务已取消。'};
const rows=new Map();
let who,selected,draft,ticker,sending=false,connecting,polling,viewSignature='',lastHistory=0,focusTicket=0,lastItems=[],threadIds=[];
let talks=[],topic,talkIndex=0;
let chatModel,modelMode=false,modelHistory=[],modelTurn;
function clearModel(){
  modelMode=false;modelHistory=[];modelTurn?.abort();modelTurn=undefined;
}
function modelUi(){
  const codexDev=who?.dev===true&&who.sample===true&&!who.fake;
  $('form').classList.toggle('codex-dev',codexDev);
  $('send').classList.toggle('model-send',modelMode);
  $('enter-hint').textContent=(modelMode?'Enter 模型聊天':codexDev?'Enter 提交 Codex 任务（须批准）':'Enter 本机问答')+' · Shift + Enter 换行';
  $('send').firstChild.textContent=modelMode?'发送给模型':codexDev?'本机问答':'发送 · 本机问答';
  if(!surface.modelChat)return;
  const available=Boolean(who&&chatModel);
  $('model-panel').hidden=!available;
  $('model-mode').disabled=!available||sending||Boolean(draft||checking||pendingId);
  $('model-mode').setAttribute('aria-pressed',String(modelMode));
  $('model-mode').textContent=modelMode?'切回本机问答':'使用模型聊天 · '+(chatModel||'');
  $('model-notice').textContent=available?'模型服务：Ollama · 127.0.0.1:11434。仅在模型模式发送输入和最近两轮模型对话，不发送任务信息。':'';
}
if(surface.modelChat)$('model-mode').addEventListener('click',()=>{
  if(!who||!chatModel||sending||draft||checking||pendingId)return;
  if(modelMode){clearModel();showStatus('已切回本机问答，模型上下文已清空。');}
  else{modelMode=true;showStatus('已选择 '+chatModel+'；点击发送才会向本机 Ollama 发出问题。');}
  ui();$('message').focus();
});
let executorGeneration=0;
const acp=mountAcpChooser($,session=>request(session,tasks+'/acp-options',{},15000),
  ()=>({session:who,generation:executorGeneration}),view=>Boolean(view.session)&&activeExecutor(view.session,view.generation),
  ()=>Boolean(who)&&!sending&&!draft&&!pendingId&&!checking,()=>{$('executor-pill').open=false;$('executor-pill').querySelector('summary').focus();});
const showStatus=text=>{$('status').textContent=text;};
const failure=status=>Object.assign(Error('request failed'),{status});
const same=session=>who===session&&!session.signal.aborted;
const devReconnect='开发会话已失效。请在终端按 o 获取新链接。';
function ui(){
  const tag=document.querySelector('main header .tag');
  if(tag)tag.textContent=who?.fake?'Fake · 不调用真实模型':surface.badge;
  $('connect').hidden=Boolean(who);$('lock').hidden=!who;$('form').hidden=!who;
  $('new').disabled=!who||sending||Boolean(draft);$('send').disabled=!who||sending||Boolean(draft);
  $('recovery').hidden=!who||!pendingId||sending;
  $('recover').disabled=checking;$('forget').disabled=checking;
  $('delegate').disabled=!who||sending||checking||Boolean(pendingId&&!draft);$('delegate').textContent=draft?'重试委派':'交给 Agent';
  if(modelMode)$('delegate').disabled=true;
  $('message').readOnly=sending||Boolean(draft);acp.sync();modelUi();
}
function lock(message='已断开。服务器上的任务不会因断开而停止。'){
  tabDevToken(null);clearPending();checking=false;who?.abort();who=undefined;connecting?.abort();connecting=undefined;clearTimeout(ticker);ticker=undefined;
  rows.clear();selected=draft=polling=undefined;sending=false;lastHistory=0;++focusTicket;viewSignature='';lastItems=[];threadIds=[];renderHistory.last='';
  talks=[];topic=undefined;talkIndex=0;chatModel=undefined;clearModel();
  acp.reset();closeCapsules();$('acceptance').hidden=true;$('acceptance-check').disabled=false;
  $('recent').replaceChildren();$('thread').replaceChildren();$('thread').hidden=true;$('welcome').hidden=false;
  $('message').value='';$('token').value='';$('connect').querySelector('button').disabled=false;
  showStatus(message);ui();
}
async function request(session,path,body,timeout=4500,extra){
  const sign=AbortSignal.any([session.signal,AbortSignal.timeout(timeout),...(extra?[extra]:[])]);
  const response=await fetch(path,{method:body===undefined?'GET':'POST',signal:sign,cache:'no-store',
    redirect:'error',credentials:'omit',headers:{authorization:surface.authorizationPrefix+session.key,
    ...(body===undefined?{}:{'content-type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body)});
  if(!response.ok){
    const err=failure(response.status);
    if(body?.acpChoice&&response.status===409){
      const data=await response.json().catch(()=>null);
      if(data?.code==='ACP_CHOICE_UNCONFIRMED')err.choiceUnconfirmed=true;
    }
    throw err;
  }
  return response.json();
}
function clearExecutor(){
  ++executorGeneration;
  $('executor-check').hidden=true;$('executor-check').disabled=false;
  $('executor-name').textContent=surface.executorName;
  $('executor-status').textContent=surface.executorStatus;acp.close();
}
function closeCapsules(){
  $('permission-pill').open=false;$('executor-pill').open=false;clearExecutor();
}
function activeExecutor(session,generation){return same(session)&&generation===executorGeneration&&$('executor-pill').open;}
$('permission-pill').addEventListener('toggle',()=>{if($('permission-pill').open)$('executor-pill').open=false;});
$('executor-pill').addEventListener('toggle',async()=>{
  if(!$('executor-pill').open){clearExecutor();return;}
  $('permission-pill').open=false;
  if(!production||!who)return;
  const session=who,generation=++executorGeneration;
  $('executor-status').textContent='正在读取运行端能力…';
  try{
    const capabilities=await request(session,tasks+'/features');
    if(!activeExecutor(session,generation))return;
    acp.availability(capabilities?.operatorSettings?.acpModelSelection);
    if(capabilities?.operatorSettings?.agentReadiness!==true){
      $('executor-status').textContent=$('acp-probe').hidden?'此运行端没有可核对的本机接入。':'可读取本机 Agent 上报的模型选项。';return;
    }
    $('executor-check').hidden=false;
    $('executor-status').textContent='可主动检查已登记 Agent 的握手和认证，不会创建会话或启动任务。';
  }catch{if(activeExecutor(session,generation))$('executor-status').textContent='暂时无法读取接入状态。';}
});
$('executor-check').addEventListener('click',async()=>{
  const session=who,generation=executorGeneration,button=$('executor-check');
  if(!session||!activeExecutor(session,generation)||button.hidden||button.disabled)return;
  button.disabled=true;$('executor-status').textContent='正在检查握手与认证…';
  try{
    const result=await request(session,tasks+'/agent-readiness',{},5500);
    if(!activeExecutor(session,generation))return;
    if(result?.registration!=='registered'||typeof result.label!=='string'){
      $('executor-status').textContent='当前未确认可用的本机 Agent。';return;
    }
    $('executor-name').textContent=result.label.slice(0,48);acp.name();
    if(result.handshake==='version_mismatch'){
      $('executor-status').textContent='Agent 返回 ACP v1；此运行端需要 ACP v2，未检查登录。请使用支持 ACP v2 的适配器。';return;
    }
    const connection=result.handshake==='confirmed'?'握手已确认':'握手未确认';
    const auth={authenticated:'认证已确认',unauthenticated:'尚未认证',not_required:'不要求认证',unknown:'未上报认证状态'};
    $('executor-status').textContent=connection+' · '+(Object.hasOwn(auth,result.authentication)?auth[result.authentication]:auth.unknown)+($('acp-probe').hidden?'。模型和推理档位未上报。':'。可另行读取模型选项。');
  }catch{if(activeExecutor(session,generation))$('executor-status').textContent='此次连接检查未确认。';}
  finally{if(activeExecutor(session,generation))button.disabled=false;}
});
$('acceptance-check').addEventListener('click',async()=>{
  const session=who,button=$('acceptance-check'),result=$('acceptance-result');
  if(!session||$('acceptance').hidden||button.disabled)return;
  button.disabled=true;result.textContent='正在检查握手和登录状态，不会发出测试消息…';
  try{
    const state=await request(session,tasks+'/agent-readiness',{},5500);
    if(!same(session))return;
    if(state?.handshake==='version_mismatch'){
      result.textContent='Codex 适配器返回 ACP v1；此运行端需要 ACP v2。请更新适配器后再检查，无需重新登录。';
    }else if(state?.handshake!=='confirmed'){
      result.textContent='未确认 ACP 2.0 握手。请检查 Codex ACP 是否可启动、版本是否支持 ACP 2.0。';
    }else if(state.authentication==='unauthenticated'){
      result.textContent='ACP 握手正常，但 Codex 未登录。请在终端运行 pnpm dev --login，再回来重新检查。';
    }else if(state.authentication==='authenticated'||state.authentication==='not_required'){
      result.textContent='ACP 握手正常，可以提交测试消息。收到 Codex 回复且任务完成才算验收通过。';
    }else{
      result.textContent='ACP 握手正常，但未收到明确的登录状态，不代表未登录。可以点「交给 Agent」并批准；Rundo 会在发送任务正文前再次核对。';
    }
  }catch{if(same(session))result.textContent='未能检查接入，请重试。';}
  finally{if(same(session))button.disabled=false;}
});
$('form').addEventListener('keydown',event=>{
  if(event.key!=='Escape')return;
  const capsule=event.target.closest?.('details.capsule');
  if(capsule?.open){event.preventDefault();capsule.open=false;capsule.querySelector('summary').focus();}
});
function record(value,id){
  const task=value?.task;
  if(!task||!uuid.test(task.id)||(id&&id!==task.id)||!Object.hasOwn(labels,task.state))throw Error('task');
  return task;
}
function parseHistory(payload){
  const items=production?payload?.items:payload?.tasks;
  if(!Array.isArray(items)||items.length>40)throw Error('history');
  // The chat lane shows Web tasks only; original IM threads remain in the scoped workbench.
  return items.filter(row=>row&&uuid.test(row.id)&&Object.hasOwn(labels,row.state)&&(!production||row.source===undefined));
}
function remember(id){
  let row=rows.get(id);
  if(!row){
    row={id,state:'queued',after:0,output:'',loaded:false};
    rows.set(id,row);
  }
  return row;
}
function renderHistory(items){
  const old=Array.from(rows.values()).filter(r=>r.text||r.loaded);
  const order=new Map([...old.reverse(),...items].map(row=>[row.id,row]));
  for(const row of items)remember(row.id);
  const sig=[selected,...Array.from(order.values(),row=>[row.id,rows.get(row.id)?.state,rows.get(row.id)?.text])];
  const signature=JSON.stringify(sig);
  if(renderHistory.last===signature)return;
  // Do not put task or credential data into an attribute: the signature lives in memory.
  renderHistory.last=signature;
  $('recent').replaceChildren();
  for(const item of Array.from(order.values()).slice(0,25)){
    const row=rows.get(item.id),li=document.createElement('li'),button=document.createElement('button');
    button.type='button';button.setAttribute('aria-current',String(row.id===selected));
    const name=row.text?.replace(/\s+/g,' ').slice(0,28)||'任务 '+row.id.slice(0,8);
    button.textContent=name+' · '+labels[row.state];
    button.addEventListener('click',()=>void open(row.id));
    li.append(button);$('recent').append(li);
  }
  // History is bounded independently of the durable tasks on the server.
  for(const id of rows.keys()){
    if(rows.size<=50)break;
    if(id!==selected&&!threadIds.includes(id)&&!items.some(item=>item.id===id))rows.delete(id);
  }
}
function updateHistory(value){
  lastItems=parseHistory(value);lastHistory=Date.now();
  for(const row of lastItems){const cached=remember(row.id);if(cached.id!==selected||!cached.loaded)cached.state=row.state;}
  renderHistory(lastItems);paint();
}
function add(parent,tag,text,cls){
  const element=document.createElement(tag);if(cls)element.className=cls;
  if(text!==undefined)element.textContent=text;parent.append(element);return element;
}
function action(parent,label,fn,disabled=false){
  const btn=add(parent,'button',label);btn.type='button';btn.disabled=disabled;btn.addEventListener('click',fn);return btn;
}
function paint(){
  const row=selected&&rows.get(selected);
  const hasMessages=Boolean(row||talks.length);
  $('welcome').hidden=hasMessages;$('thread').hidden=!hasMessages;
  const prior=threadIds.filter(id=>id!==selected).map(id=>rows.get(id)).filter(Boolean);
  const signature=JSON.stringify([talks,prior.map(item=>[item.id,item.text,item.state,item.summary,item.inlineReply?item.output:undefined]),row?.id,row?.text,row?.state,row?.summary,row?.gate,row?.review,row?.acpReview,row?.output,row?.revealed,row?.acting,row?.availability,row?.loaded,row?.rollbackReview]);
  if(signature===viewSignature)return;
  viewSignature=signature;$('thread').replaceChildren();
  let next=0;
  const renderTalks=until=>{
    while(next<talks.length&&talks[next].index<=until){
      const talk=talks[next++],card=add($('thread'),'article',undefined,'exchange');
      const user=add(card,'div',undefined,'bubble you');add(user,'strong','你');const question=add(user,'p',talk.question);
      const assistant=add(card,'div',undefined,'bubble agent');add(assistant,'strong',talk.model?'模型 · '+talk.model:'Rundo 操作问答');add(assistant,'p',talk.answer);
      if(talk.unsupported){
        const button=action(assistant,'带入委派草稿',()=>{
          // Restoring local text is not delegation. Never replace an unconfirmed request or an edited draft.
          if(!who||!talks.includes(talk))return;
          if(sending||draft||checking||pendingId){showStatus('请先核对当前委派，再带入这个问题。未改动输入框。');return;}
          const input=$('message');
          if(input.value!==''&&input.value!==talk.question){
            showStatus('输入框已有草稿，已保留。请先处理当前草稿，等输入框清空后再带入这个问题。');
          }else{
            clearModel();ui();input.value=talk.question;showStatus('原问题已带入，尚未提交。可以先编辑，再点「交给 Agent」。');
          }
          input.focus();
        });
        question.id='chat-question-'+talk.index;button.setAttribute('aria-describedby',question.id);
        button.setAttribute('aria-controls','chat-message');
      }
    }
  };
  if(!row){renderTalks(Infinity);return;}
  for(const earlier of prior){
    renderTalks(earlier.afterTalk??0);
    const old=add($('thread'),'article',undefined,'exchange');
    if(earlier.text){const user=add(old,'div',undefined,'bubble you');add(user,'strong','你');add(user,'p',earlier.text);}
    const agent=add(old,'div',undefined,'bubble agent');add(agent,'strong','Agent');
    if(earlier.inlineReply&&earlier.output)add(agent,'pre',earlier.output);
    else add(agent,'p',earlier.summary||statusText[earlier.state]);
    action(agent,'查看这条任务',()=>void open(earlier.id));
  }
  renderTalks(row.afterTalk??0);
  const exchange=add($('thread'),'article',undefined,'exchange');
  if(row.text){
    const bubble=add(exchange,'div',undefined,'bubble you');add(bubble,'strong','你');add(bubble,'p',row.text);
  }
  const reply=add(exchange,'div',undefined,'bubble agent');add(reply,'strong','Agent');
  const state=row.loaded?(row.gate?'正在等待你确认执行。':statusText[row.state]):'正在读取这条任务…';
  add(reply,'p',state).setAttribute('role','status');
  if(row.availability==='no_executor'||row.availability==='unknown')
    add(reply,'p','接单时尚未确认可用的本机 Agent。任务仍保留，请检查工作台中的 Agent 接入。');
  if(row.summary)add(reply,'p',row.summary);
  if(row.manualHandoff&&who){
    const session=who,own=row.id;
    action(reply,'发起 Agent 接班',()=>void openManualHandoff((path,body)=>request(session,tasks+'/'+own+path,body),
      ()=>same(session)&&selected===own,id=>void open(id,true)));
  }
  if(row.handoffNext)action(reply,'查看接班任务',()=>void open(row.handoffNext,true));
  if(row.gate){
    if(row.review){
      const review=add(reply,'details');review.open=true;
      add(review,'summary','将发送给 Agent 的完整内容');add(review,'pre',row.review);
      if(row.acpReview!==''&&row.acpReview!==undefined)add(review,'p',row.acpReview??'无法核对固定模型，不可批准。');
      if(row.handoffReview){
        const value=row.handoffReview,access={read:'只读','approved-writes':'仅已批准写入',unrestricted:'不受限'};
        if(value.repeatedFailureReview===true)add(review,'p','原任务和已审批重试均已失败并退出。备用 Agent 等待单独审批，尚未启动。');
        if(value.automaticProviderReview===true)add(review,'p','原 Agent 确认限流。Rundo 已准备接班，尚未启动。');
        add(review,'p','接班 Agent：'+value.target+' · '+(access[value.access]??'权限未确认'));
        add(review,'p','参考摘要（不是指令）：');
        add(review,'pre',value.summary);
        add(review,'p','产物引用：'+value.artifactCount+' 项（不发送文件正文）');
      }
    }
    const bar=add(reply,'div',undefined,'actions');
    action(bar,'批准执行',()=>void decide(row,'approve'),row.acting||row.acpReview===null);
    action(bar,'拒绝',()=>void decide(row,'reject'),row.acting);
  }else if(row.loaded&&runningStates.has(row.state)&&row.state!=='cancel_requested'){
    action(reply,'请求取消',()=>void cancel(row),row.acting);
  }
  if(production&&row.loaded&&!row.gate&&row.state!=='queued'){
    if(row.inlineReply){
      if(row.output)add(reply,'pre',row.output);
    }else if(!row.revealed)action(reply,'查看 Agent 回复',()=>{row.revealed=true;paint();void refreshSelected();});
    else{
      add(reply,'pre',row.output||'尚无已确认的输出。');
      action(reply,'收起回复',()=>{row.revealed=false;row.after=0;row.output='';paint();});
    }
  }
  if(production&&row.rollbackReview&&who){
    const session=who,container=add(reply,'div',undefined,'rollback-review');
    mountRollbackReview(container,(step,body)=>request(session,tasks+'/'+row.id+'/rollback/'+step,body),
      ()=>same(session)&&selected===row.id);
  }
  exchange.setAttribute('aria-label','任务 '+row.id.slice(0,8));
  renderTalks(Infinity);
}
async function inspect(session,row,ticket=focusTicket,prior=false){
  const inView=()=>same(session)&&rows.get(row.id)===row&&ticket===focusTicket&&
    (prior?row.inlineReply&&threadIds.includes(row.id):selected===row.id);
  const value=await request(session,tasks+'/'+row.id);
  if(!inView())return;
  const task=record(value,row.id),a=task.approval,p=task.promptReview;
  row.state=task.state;row.loaded=true;row.rollbackReview=task.rollbackReview===true;
  row.manualHandoff=task.manualHandoff===true;
  row.handoffReview=task.handoffReview;
  row.acpReview=acpSelectionReview(task.acpSelection);
  if(row.expectedAcp){
    const equal=(a,b)=>a?.configId===b?.configId&&a?.value===b?.value;
    if(!task.acpSelection||!equal(row.expectedAcp.model,task.acpSelection.model)||!equal(row.expectedAcp.effort,task.acpSelection.effort))row.acpReview=null;
  }
  row.handoffNext=uuid.test(task.handoffNext?.id??'')?task.handoffNext.id:undefined;
  if(!row.text&&!production&&typeof task.text==='string')row.text=task.text.slice(0,12000);
  row.summary=typeof (production?task.executionSummary:task.summary)==='string'?(production?task.executionSummary:task.summary).slice(0,1000):'';
  row.review=production&&typeof p?.text==='string'&&p.actionDigest===a?.actionDigest?p.text:'';
  if(task.privateRulesUnavailable===true)row.summary='私有规则与当前工作区登记不匹配；请恢复原登记，或重新提交新任务。';
  row.gate=task.privateRulesUnavailable!==true&&task.state==='queued'&&a?.state==='pending'&&uuid.test(a.id)&&digest.test(a.actionDigest)&&(!production||row.review)?
    {approvalId:a.id,actionDigest:a.actionDigest}:undefined;
  paint();renderHistory(lastItems);
  // Only a submitted chat turn opts in to inline output. Browsing older tasks remains explicit.
  const inline=row.inlineReply&&!row.gate&&!runningStates.has(row.state)&&(!row.inlineRead||row.moreOutput);
  if(production&&(row.revealed||inline)){
    const after=row.after;
    const pages=await request(session,tasks+'/'+row.id+'/output?after='+after);
    if(!inView()||(!row.revealed&&!inline)||row.after!==after)return;
    if(!Array.isArray(pages?.chunks)||pages.chunks.length>32||!pages.chunks.every((chunk,i)=>chunk?.seq===after+i+1&&typeof chunk.text==='string'&&chunk.text.length<=32000)||
      pages.nextAfter!==after+pages.chunks.length||pages.nextAfter>128)throw Error('output cursor');
    if(inline)row.inlineRead=true;
    row.after=pages.nextAfter;row.moreOutput=pages.chunks.length===32&&row.after<128;
    row.output=(row.output+pages.chunks.map(chunk=>chunk.text).join('')).slice(0,32000);
    paint();
  }
}
function recover(session,error,text){
  if(!same(session))return;
  if(error?.status===401)lock(session.dev?devReconnect:'令牌失效，请重新连接。服务器任务不受影响。');
  else showStatus(text);
}
async function refreshSelected(){
  const session=who,row=selected&&rows.get(selected);
  if(!session||!row||row.acting||polling)return;
  const ticket=focusTicket,marker={};polling=marker;
  try{await inspect(session,row,ticket);}
  catch(e){if(ticket===focusTicket)recover(session,e,'暂时无法读取任务；会继续尝试，不会重新发送。');}
  finally{if(polling===marker)polling=undefined;}
}
function needsInlineRead(row){return row.inlineReply&&!row.gate&&(!row.inlineRead||row.moreOutput);}
async function schedule(session){
  if(!same(session))return;
  const row=selected&&rows.get(selected);
  if(row&&(!row.loaded||runningStates.has(row.state)||(row.revealed&&row.moreOutput)||needsInlineRead(row)))await refreshSelected();
  // A turn can finish after the user sends another. Only poll turns from the open conversation.
  if(same(session)){
    const earlier=threadIds.filter(id=>id!==selected).map(id=>rows.get(id)).filter(r=>r?.inlineReply&&(!r.loaded||needsInlineRead(r)));
    await Promise.all(earlier.map(r=>inspect(session,r,focusTicket,true).catch(()=>{})));
  }
  if(same(session)&&Date.now()-lastHistory>3000){
    try{const value=await request(session,listPath);if(same(session))updateHistory(value);}
    catch(e){recover(session,e,'最近任务暂时无法更新。');}
  }
  if(same(session))ticker=setTimeout(()=>void schedule(session),1100);
}
async function open(id,append=false){
  if(!who||!uuid.test(id))return;
  const previous=selected&&rows.get(selected);
  if(!append)clearThreadReplies();
  else if(!previous?.inlineReply)clearReply();
  if(!append){talks=[];topic=undefined;talkIndex=0;clearModel();ui();}
  const nextIds=append?[...threadIds.filter(key=>key!==id),id].slice(-8):[id];
  for(const key of threadIds)if(!nextIds.includes(key)){
    const retired=rows.get(key);
    if(retired){clearReply(retired);retired.inlineReply=false;}
  }
  threadIds=nextIds;
  selected=id;++focusTicket;polling=undefined;
  const row=remember(id);if(!append)row.afterTalk=0;
  paint();renderHistory(lastItems);await refreshSelected();
}
function clearReply(row=selected&&rows.get(selected)){
  if(row){row.revealed=false;row.after=0;row.output='';row.moreOutput=false;row.inlineRead=false;}
}
function clearThreadReplies(){
  for(const id of threadIds){
    const row=rows.get(id);
    if(row){clearReply(row);row.inlineReply=false;}
  }
}
async function mutate(row,suffix,body,pendingText){
  const session=who;
  if(!session||selected!==row.id||row.acting)return;
  const ticket=++focusTicket;
  row.acting=true;paint();
  try{
    await request(session,tasks+'/'+row.id+suffix,body);
    if(same(session)&&ticket===focusTicket){showStatus(pendingText);await inspect(session,row,ticket);}
  }catch(e){if(ticket===focusTicket)recover(session,e,'操作未确认。正在核对状态，不会自动重试。');}
  finally{row.acting=false;if(same(session)&&ticket===focusTicket)paint();}
}
function decide(row,decision){
  if(!row.gate||decision==='approve'&&row.acpReview===null)return;
  return mutate(row,'/approval',{...row.gate,decision},decision==='approve'?'已记录批准。任务由后台执行。':'已记录拒绝。');
}
function cancel(row){return mutate(row,'/cancel',{},'已提交取消请求，最终状态以执行端确认为准。');}
async function checkPending(){
  const session=who,prior=pendingId;
  if(!session||!prior||checking||sending)return;
  checking=true;ui();showStatus('正在核对上次委派…');
  try{
    const {taskId}=await request(session,tasks+'/submission-receipt?messageId='+encodeURIComponent(prior));
    if(!same(session)||pendingId!==prior)return;
    if(typeof taskId!=='string'||!uuid.test(taskId))throw Error('invalid receipt');
    const recovered=remember(taskId);
    recovered.inlineReply=true;
    if(draft?.acpChoice)recovered.expectedAcp=draft.acpChoice;
    clearPending();draft=undefined;acp.reset();closeCapsules();
    showStatus('找到了上次委派，没有重复提交。');
    void open(taskId,true);
  }catch(error){
    recover(session,error,'上次委派尚未确认。请先核对工作台；没有自动重发。');
  }finally{if(same(session)){checking=false;ui();}}
}
$('recover').addEventListener('click',()=>void checkPending());
$('forget').addEventListener('click',()=>{
  if(!who||!pendingId||checking||sending||
    !window.confirm('停止核对不会撤销旧委派。它可能已接单，请先查看工作台再发新任务。仍要停止核对吗？'))return;
  clearPending();draft=undefined;ui();showStatus('已停止核对，未取消或重发上次委派。');
});
async function connect(key,{sample=false,fake=false,dev=false,resume=false}={}){
  if(who||connecting||!digest.test(key)){showStatus('请输入有效的 64 位本机令牌。');return;}
  const session=new AbortController();session.key=key;session.fake=fake;session.dev=dev;session.sample=sample;connecting=session;
  $('connect').querySelector('button').disabled=true;showStatus('正在连接…');
  try{
    const value=await request(session,listPath);parseHistory(value);
    if(connecting!==session||session.signal.aborted)return;
    who=session;connecting=undefined;$('token').value='';
    const retained=dev&&resume?tabPending():null;
    if(typeof retained==='string'&&uuid.test(retained))pendingId=retained;
    ui();updateHistory(value);
    if(production&&surface.modelChat&&!fake){
      // Discovery only reads the local registration: no prompts, provider calls, or optional fallback.
      void request(session,'/v1/runtime/model-chat').then(info=>{
        if(same(session)&&info?.provider==='ollama'&&info.destination==='http://127.0.0.1:11434'&&
          typeof info.model==='string'&&/^[a-z0-9][a-z0-9._-]{0,47}:[a-z0-9][a-z0-9._-]{0,47}$/.test(info.model)){
          chatModel=info.model;ui();
        }
      }).catch(()=>{});
    }
    if(sample){
      $('acceptance').hidden=false;
      $('acceptance-result').textContent='可以检查 ACP 握手与 Codex 登录。';
      if(!resume&&!$('message').value){
        $('message').value='只回复「Rundo 本机验收通过」，不要调用工具或读写文件。';
        showStatus('临时验收已连接。测试消息已填好，点「交给 Agent」，再批准执行。');
      }else showStatus('临时验收已连接。可以重新检查 Codex 接入。');
    }else showStatus(fake?'已连接 Fake。此模式不调用真实 Agent 或供应商。':'已连接。');
    $('message').focus();void schedule(session);
    if(pendingId)void checkPending();
    return true;
  }catch(error){
    if(connecting===session){connecting=undefined;$('connect').querySelector('button').disabled=false;showStatus(dev&&(error?.status===401||resume)?devReconnect:'连接未确认，请检查令牌和本机服务。');}
  }
}
$('connect').addEventListener('submit',event=>{event.preventDefault();void connect($('token').value.trim());});
async function openLocalAcceptance(){
  if(!production||location.origin!==('http://127.0.0.1:'+location.port))return;
  const grant=/^#rundo-try=([a-f0-9]{48})$/.exec(location.hash)?.[1];
  if(!grant)return;
  // The one-use grant must not remain in browser history, even on error.
  window.history.replaceState(null,'',location.pathname+location.search);
  showStatus('正在连接临时验收…');
  try{
    const result=await fetch('/v1/runtime/local-acceptance/connect',{method:'POST',cache:'no-store',
      credentials:'omit',redirect:'error',headers:{'content-type':'application/json'},
      body:JSON.stringify({code:grant}),signal:AbortSignal.timeout(4000)});
    if(!result.ok)throw Error('acceptance');
    const {token}=await result.json();
    if(typeof token!=='string'||!digest.test(token))throw Error('acceptance');
    await connect(token,{sample:true});
  }catch{showStatus('验收链接已使用或过期。请停止并重新运行 pnpm dev --driver=codex。');}
}
async function openDevBrowser(){
  if(!production||location.origin!==('http://127.0.0.1:'+location.port))return false;
  const address=new URL(location.href);
  const fragment=address.hash.startsWith('#rundo-dev=')?address.hash.slice(11):null;
  const code=fragment??address.searchParams.get('dev_token');
  if(code!==null){
    if(fragment!==null)address.hash='';
    address.searchParams.delete('dev_token');
    history.replaceState(null,'',address.pathname+address.search+address.hash);
    tabDevToken(null);clearPending();
    if(!/^[a-f0-9]{48}$/.test(code)){showStatus('开发登录链接无效。请在终端按 o 获取新链接。');return true;}
    try{
      const response=await fetch('/v1/runtime/dev/connect',{method:'POST',cache:'no-store',
        credentials:'omit',redirect:'error',headers:{'content-type':'application/json'},
        body:JSON.stringify({code}),signal:AbortSignal.timeout(4000)});
      if(!response.ok)throw Error();
      const {token,sample,fake}=await response.json();
      if(typeof token!=='string'||!digest.test(token)||!await connect(token,{sample:sample===true,fake:fake===true,dev:true}))throw Error();
      tabDevToken(JSON.stringify({token,sample:sample===true,fake:fake===true}));
    }catch{showStatus('开发登录链接已使用或过期。请在终端按 o 获取新链接。');}
    return true;
  }
  if(location.hash.startsWith('#rundo-try='))return false;
  const retained=tabDevToken();
  if(typeof retained==='string'){
    try{
      const saved=JSON.parse(retained);
      if(typeof saved?.token==='string'&&digest.test(saved.token)){
        if(!await connect(saved.token,{sample:saved.sample===true,fake:saved.fake===true,dev:true,resume:true}))tabDevToken(null);
        return true;
      }
    }catch{}
    tabDevToken(null);clearPending();
  }
  return false;
}
$('lock').addEventListener('click',()=>{lastItems=[];renderHistory.last='';lock();$('token').focus();});
$('new').addEventListener('click',()=>{
  if(sending||draft||!who)return;
  clearModel();ui();clearThreadReplies();
  closeCapsules();
  threadIds=[];talks=[];topic=undefined;talkIndex=0;selected=undefined;++focusTicket;paint();renderHistory(lastItems);$('message').focus();
  showStatus('新的对话不会打断正在后台运行的任务。');
});
$('message').addEventListener('keydown',event=>{
  if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){
    event.preventDefault();
    const button=who?.dev&&who.sample&&!who.fake&&!modelMode?$('delegate'):$('send');
    if(!button.disabled)$('form').requestSubmit(button);
  }
});
$('form').addEventListener('submit',async event=>{
  event.preventDefault();
  const session=who,text=$('message').value.trim();
  if(!session||sending||!text)return;
  if(new TextEncoder().encode(text).byteLength>12000){showStatus('内容太长，请缩短后重试。');return;}
  if(event.submitter!==$('delegate')){
    if(draft)return;
    if(modelMode){
      if(!chatModel||checking||pendingId)return;
      const size=s=>new TextEncoder().encode(s).byteLength;
      if(size(text)>4096){showStatus('模型问题最长 4096 字节，请缩短后重试。');return;}
      const registered=chatModel,turn=new AbortController();modelTurn=turn;
      const history=modelHistory.slice(-2);
      while(history.length&&history.reduce((s,p)=>s+size(p.question)+size(p.answer),size(text))>16384)history.shift();
      sending=true;ui();showStatus('正在等模型回答；没有创建任务。');
      try{
        const value=await request(session,'/v1/runtime/model-chat',{model:registered,history,question:text},33000,turn.signal);
        if(!same(session)||modelTurn!==turn)return;
        if(value?.model!==registered||typeof value.answer!=='string'||!value.answer.trim()||size(value.answer)>8192)throw Error('model');
        modelHistory=[...history,{question:text,answer:value.answer}].slice(-2);
        talks=[...talks,{index:++talkIndex,question:text,answer:value.answer,model:registered}].slice(-12);
        $('message').value='';paint();showStatus('模型已回答，未创建任务。');
      }catch(e){
        if(same(session)&&modelTurn===turn)recover(session,e,'未收到可确认的模型回答；输入已保留，不会自动重发或委派。');
      }finally{
        if(same(session)){if(modelTurn===turn)modelTurn=undefined;sending=false;ui();$('message').focus();}
      }
      return;
    }
    // Local questions only use task metadata already loaded. They cannot submit a task or invoke its Worker.
    const scoped=new Map(lastItems.map(item=>[item.id,item]));
    for(const id of threadIds)if(!scoped.has(id)&&rows.has(id))scoped.set(id,rows.get(id));
    const counts={pending:0,running:0,succeeded:0,other:0,total:scoped.size};
    for(const item of scoped.values()){
      const known=rows.get(item.id),state=known?.state??item.state;
      if(state==='queued'&&(known?.gate||(!known?.loaded&&(item.approval==='pending'||item.attention==='task'))))counts.pending++;
      else if(state!=='queued'&&runningStates.has(state))counts.running++;
      else if(state==='succeeded')counts.succeeded++;
      else counts.other++;
    }
    const result=localReply(text,topic,counts);
    const answer=chatModel&&result.topic===undefined?'本机操作问答无法回答这个问题。可以选择模型聊天并重新输入；这条问题没有发送给模型。':result.answer;
    topic=result.topic;talks=[...talks,{index:++talkIndex,question:text,answer,unsupported:result.topic===undefined}].slice(-12);
    $('message').value='';paint();showStatus('只回答问题，未提交任务。');$('message').focus();return;
  }
  // Reuse the exact request if acknowledgement is lost. Never launch a second task on retry.
  if(checking||pendingId&&!draft)return;
  if(!draft){
    let acpChoice;
    try{acpChoice=acp.read();}catch{showStatus('所选模型需要重新确认。请打开执行体重新读取并选择，或明确改用 Agent 默认；任务未发送。');return;}
    draft={messageId:crypto.randomUUID(),text,...(acpChoice?{acpChoice}:{})};
  }
  const submitted=draft;
  // Only the request identity survives reload; the prompt stays in memory.
  if(session.dev||submitted.acpChoice)pendingId=submitted.messageId;
  if(session.dev)tabPending(pendingId);
  sending=true;ui();showStatus('正在接单…');
  try{
    const value=await request(session,tasks,{...surface.source,...submitted});
    if(!same(session))return;
    const task=record(value),row=remember(task.id);
    row.expectedAcp=submitted.acpChoice;row.inlineReply=true;
    row.text=submitted.text;row.afterTalk=talkIndex;row.state=task.state;row.availability=value.executionAvailability;
    if(pendingId===submitted.messageId)clearPending();
    draft=undefined;acp.reset();closeCapsules();$('message').value='';showStatus('已接单。此页面不会阻塞后台执行。');
    void open(task.id,true);
  }catch(e){
    if(same(session)&&e?.choiceUnconfirmed){
      acp.invalidate();showStatus('模型选项未获确认。请先核对上次委派；如决定停止核对，请重新选择模型后再委派。未自动重发。');
    }else recover(session,e,'未收到接单确认。请点「重试委派」核对同一条消息，不会另起任务。');
  }
  finally{if(same(session)){sending=false;ui();$('message').focus();}}
});
void openDevBrowser().then(handled=>{if(!handled)void openLocalAcceptance();});
`;
}
