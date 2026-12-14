/** The chat shell is shared by the demo and the production owner UI. Only the server chooses the adapter. */
export type ChatSurface=Readonly<{
  modelChat?:boolean;assetBase:string;workspacePath:string;taskPath:string;listPath:string;authorizationPrefix:string;runtimeDetails:boolean;
  badge:string;tokenLabel:string;connectionLabel:string;executorName:string;executorStatus:string;
  source?:Readonly<{channel:string;installation:string;thread:string}>;
}>;
export const runtimeChatSurface:ChatSurface=Object.freeze({
  assetBase:'/assets/chat',workspacePath:'/',taskPath:'/v1/runtime/tasks',listPath:'/v1/runtime/tasks?view=chat',
  authorizationPrefix:'Bearer rundo-owner-',runtimeDetails:true,badge:'实际运行',tokenLabel:'本机运行令牌',
  connectionLabel:'本机运行端',
  executorName:'查看接入',executorStatus:'打开后可核对已登记的接入。',
});

const paths={
  sliders:'M3 6h7m4 0h7M3 18h12m4 0h2M3 12h2m4 0h12M14 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM9 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm10 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  visible:'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  waiting:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  done:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 12l3 3 5-6',
  reply:'M10 5l-7 6 7 6v-4c6 0 9 2 11 6 0-8-3-10-11-10z',
  more:'M6 12a.7.7 0 1 1-1.4 0 .7.7 0 1 1 1.4 0ZM12.7 12a.7.7 0 1 1-1.4 0 .7.7 0 1 1 1.4 0ZM19.4 12A.7.7 0 1 1 18 12a.7.7 0 1 1 1.4 0Z',
  cancelled:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM8 12h8',
  failed:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v6m0 3v.2',
  theme:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 3v18',
  help:'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9 9a3 3 0 1 1 4.5 2.6c-1.1.65-1.5 1-1.5 2.4M12 17h.01',
  like:'M7 10l4-4 1-4q4 0 2 7h5q3 0 2 4l-1.5 6q-.5 2-3 2H7zM3 10h4v11H3z',
  panel:'M4 4h16v16H4z M10 4v16',
  back:'M10 5l-7 7 7 7M3 12h18',
  new:'M15 5l4 4M6 14l11-11 4 4-11 11-5 1zM20 14v6H3V4h7',
  activity:'M2 12h5l3-8 4 16 3-8h5',
  widgets:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM17.5 14v7M14 17.5h7',
  work:'M3 6h18v14H3zM8 6V3h8v3M3 11h18M10 11v2h4v-2',
  arrow:'M6 18L18 6 M7 6h11v11',
  close:'M6 6l12 12M18 6L6 18',
  refresh:'M20 11a8 8 0 10-2 6M20 4v7h-7',
  permission:'M12 3l8 3v6q-1 6-8 9-7-3-8-9V6zM9 12l2 2 4-4',
  agent:'M3 7h18v13H3zM9 12v3M15 12v3M12 7V3M10 3h4',
  attach:'M21 11 12 20a6 6 0 1 1-8-8L14 2a4 4 0 0 1 6 6L10 18a2 2 0 1 1-3-3l9-9',
  folder:'M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  notice:'M12 3l8 3v6q-1 6-8 9-7-3-8-9V6zM12 8v5m0 3v.1',
  plus:'M5 12h14M12 5v14',
  logout:'M10 4H4v16h6M9 12h12M16 7l5 5-5 5',
  review:'M13 19A8 8 0 1119 13 M15 15l6 6M7 10l3 3 5-6',
  plan:'M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1',
  hand:'M7 12V6a1.6 1.6 0 1 1 3.2 0v5-7a1.6 1.6 0 1 1 3.2 0v7-5a1.6 1.6 0 1 1 3.2 0v6-3a1.6 1.6 0 1 1 3.2 0v5a8 8 0 0 1-14.7 4l-2.4-4.4a1.7 1.7 0 0 1 2.8-1.9L7 14v-2Z',
  terminal:'M12 2l9 5v10l-9 5-9-5V7l9-5zM8 9l3 3-3 3m5 0h3',
  bolt:'M13 2 4 14h7l-1 8 10-13h-8l1-7Z',
  check:'m5 12 4 4L19 6',
  down:'M6 9l6 6 6-6',
  send:'M12 20V4M5 11l7-7 7 7',
} as const;
const icon=(name:keyof typeof paths)=>`<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
const mark=`<svg class="rundo-mark" aria-hidden="true" viewBox="0 0 64 64" fill="currentColor"><path d="M10 51V17a9 9 0 0 1 9-9h13a17 17 0 0 1 5 33.25l8.3 7.98a4.6 4.6 0 0 1-6.4 6.6L22 39.6a4.25 4.25 0 0 1 3-7.3h7a7.3 7.3 0 1 0 0-14.6H20V51a5 5 0 0 1-10 0Z"/><circle cx="53" cy="40" r="5"/></svg>`;
// The same R is used in the rail and the conversation. Only the empty
// state gets the small orbit. It carries no progress or task state.
const emblem=`<div class="mark" aria-hidden="true">
<svg class="orbit" viewBox="0 0 102 82" fill="none" stroke="currentColor">
<ellipse cx="51" cy="41" rx="49" ry="25" transform="rotate(-30 51 41)" opacity=".3"/>
<ellipse cx="51" cy="41" rx="45" ry="34" transform="rotate(25 51 41)" opacity=".16"/>
<circle cx="90" cy="13" r="4" stroke="none" fill="currentColor"/>
</svg>${mark}</div>`;
const closeButton=`<button class="icon-button" data-close type="button" aria-label="关闭">${icon('close')}</button>`;

function dialogs(){
  return `<dialog id="chat-activities" class="sheet" aria-labelledby="activity-title">
    <div id="chat-feed" class="activity-pane">
      <div class="sheet-head">
        <button id="chat-activity-back" class="pane-back" type="button" hidden>${icon('back')}活动</button>
        <h2 id="activity-title">活动</h2>
        <select id="chat-channel-filter" aria-label="筛选活动来源" hidden></select>
        <button id="chat-titles" class="icon-button" type="button" aria-pressed="false" aria-label="显示历史标题" title="本次查看期间显示网页历史标题" hidden>${icon('visible')}</button>
        <button id="chat-refresh" class="icon-button" type="button" aria-label="刷新活动">${icon('refresh')}</button>${closeButton}
      </div>
      <p class="sub" id="chat-source-note" hidden></p>
      <div class="sheet-content" id="chat-activity-rows"></div>
      <div class="sheet-foot"><p role="status" id="chat-activity-note"></p><button type="button" id="chat-more" hidden>加载更多</button></div>
    </div>
    <section id="chat-inspector" class="activity-pane" aria-labelledby="chat-inspector-title" hidden>
      <div class="sheet-head">
        <button id="chat-inspector-back" class="pane-back" type="button">${icon('back')}活动</button>
        <h2 id="chat-inspector-title">任务概览</h2>
        <button id="chat-inspector-refresh" class="icon-button" type="button" aria-label="刷新任务概览">${icon('refresh')}</button>${closeButton}
      </div>
      <div class="sheet-content" id="chat-overview">
        <div id="chat-facts"></div>
        <p id="chat-inspector-note" role="status"></p>
        <div id="chat-inspector-review"></div>
        <div id="chat-inspector-result"></div>
      </div>
    </section>
    <section id="chat-progress" class="activity-pane" aria-labelledby="chat-progress-title" hidden>
    <div class="sheet-head"><button id="chat-progress-back" class="pane-back" type="button" hidden>${icon('back')}概览</button><h2 id="chat-progress-title">任务动态</h2>
      <button id="chat-progress-refresh" class="icon-button" type="button" aria-label="刷新记录">${icon('refresh')}</button>${closeButton}</div>
    <div class="switcher" role="group" aria-label="任务动态">
      <button type="button" data-pane="log">执行记录</button>
      <button type="button" data-pane="inputs">补充说明</button>
    </div>
    <div class="sheet-content">
      <div id="chat-progress-items"></div>
      <form id="chat-input-form" class="extension-form" autocomplete="off" hidden>
        <div class="supplement-field">
          <div><label for="chat-input-text">补充给当前任务</label><button type="button" id="chat-input-copy" aria-controls="chat-input-text" hidden>带入主输入框草稿</button></div>
          <textarea id="chat-input-text" maxlength="3000" rows="4" required placeholder="补充条件或更正要求…"></textarea>
        </div>
        <details id="chat-input-extensions" hidden><summary>从扩展填入${icon('down')}</summary>
          <div id="chat-input-templates"></div>
        </details>
        <label>送达方式<select id="chat-input-mode"><option value="queue">本轮结束后追加</option><option value="steer">中止本轮并转向</option></select></label>
        <button id="chat-input-submit" type="submit" class="primary">提交核对</button>
        <button id="chat-input-edit" type="button" hidden>保留文字，继续编辑</button>
      </form>
    </div>
    <div class="sheet-foot"><p id="chat-progress-status" role="status"></p><a id="chat-progress-link" target="_blank" rel="noopener">工作台 ↗</a></div>
    </section>
  </dialog>
  <dialog id="chat-extensions" class="sheet" aria-labelledby="extension-title">
    <div class="sheet-head"><h2 id="extension-title">扩展</h2>${closeButton}</div>
    <div class="switcher" role="group" aria-label="扩展功能">
      <button type="button" data-ext="actions">快捷操作</button>
      <button type="button" data-ext="manage">管理</button>
      <button type="button" data-ext="new">添加</button>
    </div>
    <div class="sheet-content" id="chat-ext-rows"></div>
    <div class="sheet-foot"><p role="status" id="chat-ext-status">扩展只能填写草稿和打开活动。</p></div>
  </dialog>`;
}
export function agentChatHtml(surface:ChatSurface){
  const base=surface.assetBase;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>Rundo 聊天</title><link rel="stylesheet" href="${base}.css"><script src="${base}.js" defer></script></head>
<body>
<aside id="chat-sidebar" class="rail" aria-label="会话导航">
  <div class="rail-top"><div class="brand">${mark}Rundo</div>
    <button id="chat-hide-rail" type="button" class="icon-button" aria-label="收起侧栏" title="收起侧栏">${icon('panel')}</button></div>
  <button id="chat-rail-new" class="rail-item new" type="button" disabled>${icon('new')}换个话题</button>
  <nav id="chat-pages" aria-label="固定的扩展页面" hidden></nav>
  <div class="rail-bottom">
    <button id="chat-rail-manage" class="rail-item" type="button" aria-haspopup="dialog" hidden>${icon('widgets')}扩展与设置</button>
    <a class="rail-item workspace-link" href="${surface.workspacePath}" target="_blank" rel="noopener">${icon('work')}打开工作台${icon('arrow')}</a>
    <div class="rail-foot">
      <button id="chat-lock" class="rail-item" type="button" hidden>${icon('logout')}断开连接</button>
      <button type="button" class="icon-button" id="chat-theme" title="切换外观，当前跟随系统" aria-label="切换外观，当前跟随系统">${icon('theme')}</button>
      <details id="chat-help"><summary title="使用说明" aria-label="使用说明">${icon('help')}</summary>
        <div>
          <strong>如何发送</strong>
          <p>用 /help 查看用法，或用 /status 查看已载入的进度。这两项不调用 Agent。</p>
          <p>其他消息会创建独立任务，默认等你批准后执行。支持的本机 Agent 可在输入框切换发送权限。</p>
          <p id="chat-help-supplement" hidden>修改运行中的任务，可点「补充说明」或「作为补充」。输入框出现「发到」时，先核对原任务或选择「另起新任务」。追加需要单独批准。</p>
          ${surface.modelChat?'<p>选择模型聊天后，只发送问题和最近两轮模型对话，不委派任务。</p>':''}
          <p>Enter 发送　Shift + Enter 换行</p>
        </div>
      </details>
    </div>
  </div>
</aside>
<span id="chat-copy-notice" class="sr" role="status"></span>
<template id="chat-more-icon">${icon('more')}</template>
<template id="chat-quote-icon">${icon('reply')}</template>
<template id="chat-reference-icon">${icon('attach')}</template>
<template id="chat-lane-cancelled">${icon('cancelled')}</template>
<template id="chat-lane-failed">${icon('failed')}</template>
<template id="chat-feedback-icon">${icon('like')}</template>
<template id="chat-lane-attention">${icon('waiting')}</template>
<template id="chat-lane-running">${icon('activity')}</template>
<template id="chat-lane-history">${icon('done')}</template>
<div id="chat-shade" aria-hidden="true"></div>
<main>
<header>
  <div class="header-title">
    <button id="chat-show-rail" type="button" class="icon-button" aria-label="打开侧栏" title="扩展与工作台" aria-controls="chat-sidebar">${icon('panel')}</button>
    <button id="chat-new" type="button" class="icon-button" aria-label="换个话题" title="换个话题" disabled>${icon('new')}</button>
    <button id="chat-home" type="button" class="icon-button" aria-label="回到主会话" title="回到主会话" hidden>${icon('back')}<span>主会话</span></button>
    <span class="tag">${surface.badge}</span><h1 class="sr" id="chat-heading">主会话</h1>
  </div>
  <button type="button" id="chat-avatar" title="打开活动" aria-label="Rundo · 打开活动" aria-controls="chat-activities" hidden>${mark}<span>Rundo</span></button>
  <div class="header-actions">
    <details id="chat-destination" class="capsule" hidden>
    <summary id="chat-options" title="对话设置" aria-label="对话设置">${icon('sliders')}</summary>
    <div class="capsule-panel chooser">
      <strong>对话设置</strong>
      <p class="sub">新请求不自动附带对话。用 /help 和 /status 可直接查用法和进度。</p>
      ${surface.modelChat?'<button type="button" id="chat-model-mode" aria-pressed="false" hidden></button>':''}
      <div class="composer-capsules" role="group" aria-label="任务权限与执行体">
<details id="chat-permission-pill" class="capsule"><summary title="权限 · 启动前审批" aria-label="权限 · 启动前审批">${icon('permission')}<span>启动前审批</span></summary><div class="capsule-panel">
<strong id="chat-permission-name">请求审批</strong><p>在输入框左下角选择审批方式。右侧的 Agent、模型和推理程度默认用于新任务，已有任务保留自己的设置。</p>
<p id="chat-rule-scope" hidden></p>
<p class="muted">执行范围取决于登记的 Agent。完全访问只适用于单独确认的任务。</p></div></details>
</div>
      <button id="chat-manage" type="button" aria-haspopup="dialog" hidden>${icon('widgets')}扩展与设置</button>
    </div></details>
    <button id="chat-activity" type="button" aria-label="活动" title="活动" aria-controls="chat-activities" hidden>${icon('activity')}<span>活动</span><span id="chat-badge" aria-hidden="true" hidden></span></button>
  </div>
</header>
<div class="stage" id="chat-stage" data-empty="true">
<div class="flow"><section id="chat-welcome">
  ${emblem}
  <h2>今天想做什么？</h2>
  <p id="chat-intro">连接${surface.connectionLabel}，查看进展或创建任务</p>
</section>
<form id="chat-connect" autocomplete="off"><label for="chat-token">${surface.tokenLabel}</label>
<div class="field"><input id="chat-token" type="password" placeholder="输入 64 位令牌" required minlength="64" maxlength="64" autocomplete="off"><button>连接</button></div></form>
<section id="chat-thread" aria-label="对话与回复" hidden></section>
<article id="chat-outgoing" class="exchange" aria-label="正在发送的消息" hidden>
<div class="bubble you"><p id="chat-outgoing-text"></p></div>
<div class="bubble agent"><p id="chat-outgoing-phase" class="working" role="status"></p></div></article></div>
<div class="dock">
<button type="button" id="chat-results" aria-live="polite" aria-controls="chat-thread" hidden></button>
<button type="button" id="chat-latest" aria-label="回到最新回复" title="回到最新回复" hidden>${icon('arrow')}</button>
<p id="chat-write-fault" role="alert" hidden>运行记录写入异常。新执行已暂停，正在运行的任务仍可请求取消。请核对运行端。</p>
<div id="chat-context">
  <p id="chat-status" role="status">请先连接${surface.connectionLabel}。</p>
  <div id="chat-run" class="task-buttons" role="group" aria-label="当前任务操作" hidden></div>
</div>
<section id="chat-acceptance" aria-label="临时 Codex 验收" hidden>
<button id="chat-acceptance-check" type="button">检查 Codex 接入</button>
<p id="chat-acceptance-result" role="status"></p></section>
<section id="chat-recovery" aria-label="未确认的委派" hidden><button id="chat-recover" type="button">核对上次委派</button> <button id="chat-forget" type="button">停止核对</button></section>
<form id="chat-form" autocomplete="off" hidden><label class="sr" for="chat-message">提问或填写任务</label>
<span class="sr" id="chat-enter-hint" aria-live="polite">Enter 发送给 Rundo · Shift + Enter 换行</span>
<p id="chat-target" class="sub" hidden></p>
<div id="chat-route" hidden>
  <label for="chat-route-task">发到</label>
  <select id="chat-route-task" aria-describedby="chat-route-note"></select>
  <span id="chat-route-note"></span>
</div>
<p id="chat-budget" class="sub" hidden></p>
<div id="chat-model-notice" class="note" hidden><span id="chat-model-scope"></span><button type="button" id="chat-model-leave">退出模型聊天</button></div>
<div class="compose-box">
<div id="chat-draft-context" hidden>
  <div id="chat-task-chip" hidden><button id="chat-task-edit" type="button"></button><button id="chat-task-clear" type="button" aria-label="取消本次指定">${icon('close')}</button></div>
  <div id="chat-files" aria-label="已添加的资料" hidden></div>
</div>
<textarea id="chat-message" required maxlength="12000" rows="1" aria-describedby="chat-enter-hint chat-budget chat-target chat-route-note" placeholder="发送消息…" enterkeyhint="send"></textarea>
<div class="tools">
<button id="chat-commands" aria-label="添加资料或任务" title="添加" type="button" class="icon-button" aria-expanded="false" aria-haspopup="dialog" aria-controls="chat-add" hidden>${icon('plus')}</button>
<button id="chat-mode" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="chat-permissions" hidden><span>请求审批</span></button>
<button id="chat-executor" type="button" aria-haspopup="dialog" aria-expanded="false" aria-controls="chat-executor-pill" title="选择 Agent、模型和推理程度" hidden><span id="chat-executor-name">${surface.executorName}</span><span id="chat-effort-name" hidden></span></button>
<button id="chat-stop" type="button" aria-label="请求取消" title="请求取消当前任务" aria-describedby="chat-heading" hidden><span aria-hidden="true"></span></button>
<button type="submit" id="chat-send" aria-label="发送消息" title="发送给 Rundo" disabled>${icon('send')}${icon('refresh')}</button>
</div></div>
</form>
<p class="sr" id="chat-policy" hidden>新请求会保存在 Rundo，执行前由你确认</p>
</div>
</div>
</main>
<input hidden type="file" id="chat-pick-files" multiple>
<input hidden type="file" id="chat-pick-folder" webkitdirectory multiple>
<dialog id="chat-add" class="composer-menu" aria-label="添加资料或任务">
  <div id="chat-add-home">
    <h2>添加</h2>
    <button id="chat-add-files" type="button">${icon('attach')}文件 <small>文本资料</small></button>
    <button id="chat-add-folder" type="button">${icon('folder')}文件夹 <small>选择要附上的文本文件</small></button>
    <button id="chat-add-quote" type="button" hidden>${icon('reply')}引用回复</button>
    <h2>任务</h2>
    <button id="chat-add-task" type="button">${icon('new')}交办新任务 <small>单独选择本次模型</small></button>
    <button id="chat-add-continue" type="button" hidden>${icon('waiting')}继续已有任务</button>
    <div id="chat-suggestions">
      <button type="button" id="chat-view-progress">${icon('activity')}查看进展</button>
      <button type="button" data-seed="请审查当前改动，列出风险、对应位置和验证方式。先不要修改文件。">${icon('review')}审查改动</button>
      <button type="button" data-seed="请把以下目标拆成几个可执行步骤，列出依赖和验收条件。&#10;&#10;目标：">${icon('plan')}梳理计划</button>
    </div>
    <div id="chat-more-extensions" hidden><h2>扩展</h2><div id="chat-pins"></div>
      <button id="chat-browse-extensions" type="button">${icon('widgets')}浏览扩展</button>
    </div>
  </div>
  <div id="chat-add-picker" hidden><button id="chat-add-back" type="button">${icon('back')}返回</button><div id="chat-add-options"></div></div>
</dialog>
<dialog id="chat-permissions" class="composer-menu" aria-labelledby="chat-permissions-title" aria-describedby="chat-permissions-scope chat-permissions-risk">
<div class="menu-title"><h2 id="chat-permissions-title">如何审批 Agent 操作？</h2>
<button type="button" id="chat-mode-more" aria-expanded="false" aria-controls="chat-permissions-details">了解更多</button></div>
<button type="button" class="mode-option" id="chat-confirm-first" aria-pressed="true">${icon('hand')}<span><strong>请求审批</strong><span id="chat-ask-copy"></span></span>${icon('check')}</button>
<button type="button" class="mode-option" id="chat-approve-on-send" aria-pressed="false">${icon('terminal')}<span><strong>帮我审批</strong><span id="chat-auto-copy"></span></span>${icon('check')}</button>
<button type="button" class="mode-option" id="chat-full-access" aria-pressed="false">${icon('notice')}<span><strong>完全审批</strong><span id="chat-full-copy"></span></span>${icon('check')}</button>
<div class="menu-note" id="chat-permissions-details" hidden>
<p id="chat-permissions-scope"></p>
<p id="chat-permissions-risk"></p>
<p>浏览器只记普通偏好。附加资料、预填内容、项目规则和追问需要单独核对。完全访问不随下次任务恢复。</p>
</div>
</dialog>
<dialog id="chat-executor-pill" class="composer-menu capsule-panel" aria-labelledby="chat-executor-heading">
<div class="menu-title"><button type="button" id="chat-executor-back" aria-label="上一级" hidden>${icon('back')}</button><h2 id="chat-executor-heading">Agent 与模型</h2>
<button type="button" id="chat-executor-close" aria-label="关闭模型选择">${icon('close')}</button></div>
<div id="chat-quick" hidden>
  <div class="quick-level">
    <button type="button" id="chat-fast" aria-label="快速模式" aria-pressed="false" disabled>${icon('bolt')}</button>
    <strong id="chat-quick-level" aria-live="polite"></strong>
    <button type="button" id="chat-effort-reset" title="恢复默认推理程度" aria-label="恢复默认推理程度">${icon('refresh')}</button>
  </div>
  <button type="button" class="more-models" id="chat-choose-model" aria-haspopup="true" aria-controls="chat-model-list"><span></span>${icon('down')}</button>
  <div id="chat-acp-efforts" class="acp-efforts" role="group" aria-label="推理程度" hidden></div>
  <div id="chat-effort-missing" hidden>当前模型未提供推理档位</div>
  <p id="chat-fast-note" class="sub" hidden>快速模式会增加用量</p>
</div>
<div id="chat-model-list">
  <button id="chat-main-model" type="button" aria-pressed="false" hidden></button>
  <section id="chat-acp" aria-label="模型选择" hidden>
    <button id="chat-acp-default" type="button" aria-pressed="true"><span>默认<small>跟随 Agent 设置</small></span></button>
    <div id="chat-acp-models" class="acp-models" role="group" aria-label="模型"></div>
  </section>
  <section id="chat-agents" aria-label="已登记的 Agent" hidden></section>
  <button id="chat-follow-main" type="button" hidden>${icon('reply')}<span>跟随主会话</span></button>
  <button id="chat-worker-model" type="button" hidden>新任务默认 <span></span>${icon('down')}</button>
  <div id="chat-model-actions"><button id="chat-acp-probe" type="button">刷新模型</button>
    <button id="chat-executor-check" type="button" hidden>检查连接</button></div>
  <p id="chat-executor-status" role="status">${surface.executorStatus}</p>
</div>
<p id="chat-acp-status" role="status"></p>
</dialog>
<dialog id="chat-operation" aria-labelledby="chat-operation-title">
  <div class="menu-title"><h2 id="chat-operation-title">核对操作</h2><button id="chat-operation-close" type="button" aria-label="关闭操作审批">${icon('close')}</button></div>
  <div id="chat-operation-preview"></div>
  <p id="chat-operation-status" role="status" class="sub"></p>
  <div id="chat-operation-actions"></div>
</dialog>
${dialogs()}
</body></html>`;
}
