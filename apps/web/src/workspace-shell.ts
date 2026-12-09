import {createElement as h} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

/** React owns the static shell; the existing controller owns its mutable DOM. */
export const workspaceHeader=renderToStaticMarkup(h('header',null,
  h('p',{className:'eyebrow'},'RUNDO / 本机预览'),
  h('h1',null,'Web Channel'),
  h('p',null,'在一个页面完成任务提交、审批、取消和结果查看。只执行 Mock 任务。'),
  h('p',{id:'web-pulse','aria-label':'本机预览连接状态',role:'status'},'未连接本机预览。'),
  h('button',{id:'web-pulse-budget',type:'button',hidden:true,disabled:true,
    'aria-haspopup':'dialog','aria-controls':'local-settings'},''),
));

export const workspaceNavigation=renderToStaticMarkup(h('nav',{
  className:'workspace-nav','aria-label':'工作台导航',
},
  h('a',{href:'#inbox-heading'},'收件箱'),
  h('a',{href:'#submit-heading'},'任务与决策'),
  h('a',{href:'#canvas-heading'},'工作台'),
  h('a',{href:'/chat'},'Agent 聊天'),
));
