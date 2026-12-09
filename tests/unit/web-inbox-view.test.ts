import {ScheduleFormView} from '../helpers/web/schedule/form-view.ts';
import {ScheduleListView} from '../helpers/web/schedule/list-view.ts';
import {ObserveProposalView} from '../helpers/web/schedule/observe-proposal-view.ts';
import {ScheduleSnapshotView} from '../helpers/web/schedule/snapshot-view.ts';
import {ThreadReceiptView} from '../helpers/web/thread/receipt-view.ts';
import {PairInventoryView} from '../helpers/web/routing/pair-inventory-view.ts';
import {CatalogView} from '../helpers/web/agent/catalog-view.ts';
import {WorkspaceAliasView} from '../helpers/web/workspace/alias-view.ts';
import {BudgetPreferenceView} from '../helpers/web/settings/budget-preference-view.ts';
import {ActionLimitView,WatchdogView} from '../helpers/web/settings/run-guard-views.ts';
import {DepthPreferenceView,TemplatePreferenceView} from '../helpers/web/plan/preference-views.ts';
import {ApprovalPreferenceView} from '../helpers/web/settings/approval-preference-view.ts';
import {ComposerPreferenceView} from '../helpers/web/composer/preference-view.ts';
import assert from 'node:assert/strict';
import {test} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {TaskTimelineView} from '../helpers/web/task/timeline-view.ts';
import {InboxView} from '../helpers/web/inbox/view.ts';
import {PlanStepsView} from '../helpers/web/plan/view.ts';
import {ArtifactListView,SettingsNavView,TaskTreeView,TaskApprovalView} from '../helpers/web/workspace/views.ts';

test('React inbox renders ordered regions and actions as inert text without calling them',()=>{
  const render=renderToStaticMarkup(createElement(InboxView,{sections:[
    {key:'human_required',title:'需要核对',rows:[
      {key:'plan',text:'待确认 <b>测试</b>',open:()=>assert.fail('Rendering must not open an item')},
      {key:'more',text:'还有待确认的计划。'},
    ]},
    {key:'running',title:'后台进行中',rows:[]},
    {key:'schedules',title:'定时巡检',summary:true,rows:[
      {key:'count',text:'1 项',open:()=>assert.fail('Rendering must not open schedules')},
    ]},
  ]}));
  assert.equal(render,'<h3 class="rundo-inbox-attention">需要核对</h3><ul><li><button type="button" class="rundo-action">待确认 &lt;b&gt;测试&lt;/b&gt;</button></li><li>还有待确认的计划。</li></ul>'+
    '<h3>后台进行中</h3><ul></ul><h3>定时巡检</h3><button type="button" class="rundo-action">1 项</button>');
});

test('React plan lists editable Mock steps and disables unavailable or confirmed choices',()=>{
  const rows=[{id:'inspect',label:'检查 <状态>',available:true,enabled:true,node:'local' as const},
    {id:'prepare',label:'准备',available:false,enabled:false,node:'cloud' as const}];
  const view=(editable:boolean)=>renderToStaticMarkup(createElement(PlanStepsView,{
    steps:rows,editable,edit:()=>assert.fail('Rendering must not change the plan'),
  }));
  assert.match(view(true),/<input id="plan-step-inspect" type="checkbox" checked=""\/><label for="plan-step-inspect">检查 &lt;状态&gt;<\/label>/);
  assert.match(view(true),/<input id="plan-step-prepare" type="checkbox" disabled=""\/>/);
  assert.match(view(false),/<input id="plan-step-inspect" type="checkbox" disabled="" checked=""\/>/);
});

test('React task tree preserves nesting, selection, and inert labels',()=>{
  const html=renderToStaticMarkup(createElement(TaskTreeView,{branches:[{
    id:'parent',label:'<父>',current:true,children:[{id:'child',label:'子任务 · 待审批',current:false,children:[]}],
  }],open:()=>assert.fail('Rendering must not select a task')}));
  assert.equal(html,'<li><button aria-current="true" type="button" class="rundo-action">&lt;父&gt;</button><ul><li><button type="button" class="rundo-action">子任务 · 待审批</button></li></ul></li>');
});

test('React settings navigation anchors selection to the existing panel',()=>{
  const html=renderToStaticMarkup(createElement(SettingsNavView,{choices:[
    {id:'settings-show-providers',panel:'providers',label:'Agent 声明',active:true},
    {id:'settings-show-safety',panel:'safety',label:'审批与安全',active:false},
  ],select:()=>assert.fail('Rendering must not change settings')}));
  assert.match(html,/id="settings-show-providers" aria-controls="settings-providers" aria-pressed="true" type="button" class="rundo-action"/);
  assert.match(html,/id="settings-show-safety" aria-controls="settings-safety" aria-pressed="false" type="button" class="rundo-action"/);
});

test('React artifact actions keep private preview separate from explicit child input grants',()=>{
  const html=renderToStaticMarkup(createElement(ArtifactListView,{choices:[{id:'artifact-fixture',actions:[
    {key:'preview',label:'result<.log>'},{key:'grant',label:'授权给下一个子任务',pressed:false},
  ]}],take:()=>assert.fail('Rendering must not open or grant any artifact')}));
  assert.equal(html,'<li class="rundo-actions"><button type="button" class="rundo-action">result&lt;.log&gt;</button><button aria-pressed="false" type="button" class="rundo-action">授权给下一个子任务</button></li>');
});

test('React task approval renders disabled native controls and is not a plan confirmation',()=>{
  const html=renderToStaticMarkup(createElement(TaskApprovalView,{enabled:false,decide:()=>assert.fail('Rendering cannot submit an approval')}));
  assert.match(html,/role="group" aria-label="任务启动审批"/);
  assert.match(html,/id="approve" disabled="" type="button"/);
  assert.match(html,/id="reject" disabled="" type="button"/);
  assert.match(html,/不确认分派计划/);
  assert.doesNotMatch(html,/actionDigest|approvalId/);
});

test('React timeline exposes only inert status labels using native keyboard-toggleable details',()=>{
  const html=renderToStaticMarkup(createElement(TaskTimelineView,{chunks:[
    {phase:'执行',rows:[{seq:8,label:'正在执行'},{seq:9,label:'<img onerror=x>'}]},
    {phase:'ignored',rows:[]},
  ]}));
  assert.equal(html,'<details id="timeline-steps-8"><summary>执行 · &lt;img onerror=x&gt;（2 条）</summary>'+
    '<ol><li>#8 正在执行</li><li>#9 &lt;img onerror=x&gt;</li></ol></details>');
  assert.doesNotMatch(html,/<img|tabindex|open=/);
});

test('React composer defaults keep the native controls and inert reserved feedback',()=>{
  const untouched=()=>assert.fail('rendering must not alter preferences');
  const html=renderToStaticMarkup(createElement(ComposerPreferenceView,{mode:'direct',readEnabled:true,
    choiceEnabled:true,planAllowed:false,saveEnabled:false,feedback:'<fixture> 当前草稿未改动',
    read:untouched,change:untouched,save:untouched}));
  assert.match(html,/<label for="composer-default-mode">/);
  assert.match(html,/<option value="direct" selected="">直连 Mock<\/option>/);
  assert.match(html,/<option value="plan" id="composer-default-plan-option" disabled="">/);
  assert.match(html,/<button id="composer-default-save" type="button" disabled="">/);
  assert.match(html,/<p id="composer-default-current" aria-live="polite">&lt;fixture&gt; 当前草稿未改动<\/p>/);
  assert.doesNotMatch(html,/<fixture>/);
});

test('React approval preference keeps native controls and cannot save without verified controller state',()=>{
  const untouched=()=>assert.fail('rendering must not alter approval');
  const html=renderToStaticMarkup(createElement(ApprovalPreferenceView,{mode:'inherit',readEnabled:true,
    choiceEnabled:false,saveEnabled:false,feedback:'<fixture> 请重新读取',read:untouched,change:untouched,save:untouched}));
  assert.match(html,/<label for="web-policy-mode">/);
  assert.match(html,/<select id="web-policy-mode" disabled="">/);
  assert.match(html,/<option value="inherit" selected="">沿用服务器设置<\/option>/);
  assert.match(html,/<button id="web-policy-save" type="button" disabled="">/);
  assert.match(html,/<p id="web-policy-current" aria-live="polite">&lt;fixture&gt; 请重新读取<\/p>/);
  assert.doesNotMatch(html,/<fixture>/);
});

test('React plan and depth preferences render bounded known settings without invoking any action',()=>{
  const call=()=>assert.fail('rendering cannot save preferences');
  const props={readEnabled:true,choiceEnabled:true,saveEnabled:false,feedback:'<fixture>',read:call,change:call,save:call};
  const depth=renderToStaticMarkup(createElement(DepthPreferenceView,{...props,value:'1'}));
  const pool=renderToStaticMarkup(createElement(TemplatePreferenceView,{...props,selected:['check','unknown']}));
  assert.match(depth,/<option value="1" selected="">一级/);
  assert.match(depth,/<label for="depth-value">/);
  assert.match(pool,/id="step-pool-check" type="checkbox" checked=""/);
  assert.match(pool,/id="step-pool-save" type="button" disabled=""/);
  assert.doesNotMatch(pool,/unknown|<fixture>/);
  assert.match(depth,/&lt;fixture&gt;/);
});

test('React Mock guard views render bounded inputs and feedback without changing the runtime',()=>{
  const call=()=>assert.fail('rendering cannot change a guard setting');
  const props={readEnabled:true,choiceEnabled:true,saveEnabled:false,feedback:'<fixture>',read:call,change:call,save:call};
  const action=renderToStaticMarkup(createElement(ActionLimitView,{...props,value:'31'}));
  const watchdog=renderToStaticMarkup(createElement(WatchdogView,{...props,value:false}));
  assert.match(action,/id="action-limit-value" type="number" min="1" max="30" step="1" value="31"/);
  assert.match(action,/action-limit-save" type="button" disabled=""/);
  assert.match(watchdog,/id="watchdog-value" type="checkbox"/);
  assert.doesNotMatch(watchdog,/checked=""/);
  assert.match(watchdog,/&lt;fixture&gt;/);
});

test('React Mock budget uses distinct numeric-save and clear actions without rendering real fees',()=>{
  const untouched=()=>assert.fail('render cannot set Mock budget');
  const html=renderToStaticMarkup(createElement(BudgetPreferenceView,{text:'',readEnabled:true,
    choiceEnabled:true,saveEnabled:false,clearEnabled:true,output:'<fixture> 模拟点数',
    read:untouched,change:untouched,save:untouched,clear:untouched}));
  assert.match(html,/mock-budget-limit" type="number" min="0" max="1000" step="1"/);
  assert.match(html,/mock-budget-save" type="submit" disabled="">/);
  assert.match(html,/mock-budget-clear" type="button">清除模拟额度/);
  assert.match(html,/&lt;fixture&gt; 模拟点数/);
  assert.doesNotMatch(html,/<fixture>/);
});


test('React workspace aliases render an inert status and a native read button only',()=>{
  const show=(readEnabled:boolean)=>renderToStaticMarkup(createElement(WorkspaceAliasView,{
    readEnabled,output:'demo-safe：可用 <test>',read:()=>assert.fail('Rendering must not request aliases'),
  }));
  assert.match(show(false),/<button id="settings-workspace-read" type="button" disabled="">/);
  assert.match(show(true),/<button id="settings-workspace-read" type="button">/);
  assert.match(show(true),/<pre id="settings-workspace-output" role="status">demo-safe：可用 &lt;test&gt;<\/pre>/);
  assert.doesNotMatch(show(true),/<input|<form|<a |<test>/);
});


test('React registered Agent declarations are inert text, not authentication or execution controls',()=>{
  const markup=renderToStaticMarkup(createElement(CatalogView,{
    readEnabled:false,rows:[{title:'demo <agent>',tags:'标签：text',auth:'认证声明：API 密钥（不接收凭据）',fields:['密钥（必填声明）']}],
    read:()=>assert.fail('Rendering must not read an Agent declaration'),
  }));
  assert.match(markup,/<button id="catalog-read" type="button" disabled="">/);
  assert.match(markup,/<strong>demo &lt;agent&gt;<\/strong>/);
  assert.match(markup,/API 密钥（不接收凭据）/);
  assert.match(markup,/密钥（必填声明）/);
  assert.doesNotMatch(markup,/<input|<form|<a |<agent>/);
});


test('React mock inventory renders a read-only status without pairing or credential controls',()=>{
  const show=(readEnabled:boolean)=>renderToStaticMarkup(createElement(PairInventoryView,{
    readEnabled,status:'已配对 1 个模拟节点。',rows:[{nodeId:'fixture <node>',label:'未连接'}],
    read:()=>assert.fail('Rendering must not start inventory read'),
  }));
  assert.match(show(false),/<button id="pair-nodes-read" type="button" disabled="">/);
  assert.match(show(true),/<button id="pair-nodes-read" type="button">/);
  assert.match(show(true),/<p id="pair-nodes-status" role="status">已配对 1 个模拟节点。<\/p>/);
  assert.match(show(true),/<li>fixture &lt;node&gt; · 未连接<\/li>/);
  assert.doesNotMatch(show(true),/<input|<form|<a |<node>|pair-issue|pair-redeem/);
});


test('React Mock receipts present read-only groups and inert text without actions',()=>{
  const view=(groups:{label:string;rows:string[]}[])=>renderToStaticMarkup(createElement(ThreadReceiptView,{groups}));
  const markup=view([{label:'待审批',rows:['test <not-html>']},{label:'需人工核对',rows:[]}]);
  assert.match(markup,/<section aria-label="待审批"><h3>待审批<\/h3><ul><li>test &lt;not-html&gt;<\/li>/);
  assert.match(markup,/<section aria-label="需人工核对"><h3>需人工核对<\/h3><p>暂无。<\/p>/);
  assert.doesNotMatch(markup,/<a |<button|<form|<not-html>/);
  assert.equal(view([]),'<div id="thread-preview-output" aria-live="polite"></div>');
});


test('React historical schedule snapshots are inert labels with no task actions',()=>{
  const view=(rows:string[])=>renderToStaticMarkup(createElement(ScheduleSnapshotView,{rows}));
  assert.match(view(['只读 · 当时记录为已安排 · 0/2 次','观察 · 快照已过期 <x>']),/<li>只读 · 当时记录为已安排 · 0\/2 次<\/li><li>观察 · 快照已过期 &lt;x&gt;<\/li>/);
  assert.doesNotMatch(view(['fixture']),/<button|<a |<form|<input/);
  assert.equal(view([]),'<ul id="schedule-snapshot-items" aria-label="历史巡检快照"></ul>');
});


test('React Observe proposals escape suggestion text and show only the explicit review dismissal',()=>{
  const view=(rows:{id:string;suggestion:string}[],dismissEnabled=true)=>renderToStaticMarkup(createElement(ObserveProposalView,{
    rows,dismissEnabled,loaded:true,hasMore:false,dismiss:()=>assert.fail('Rendering must not dismiss a proposal'),
  }));
  const markup=view([{id:'a',suggestion:'<em>not markup</em>'}],false);
  assert.match(markup,/待人工复核：&lt;em&gt;not markup&lt;\/em&gt;/);
  assert.match(markup,/<button type="button" disabled="">忽略这条观察提议<\/button>/);
  assert.doesNotMatch(markup,/<form|<em>|<a /);
  assert.match(view([]),/暂无待复核的观察提议/);
});


test('React SQLite Mock schedule controls separate future stops from viewing existed tasks',()=>{
  const render=(enabled:boolean)=>renderToStaticMarkup(createElement(ScheduleListView,{enabled,rows:[
    {id:'live',label:'只读 <test> 已安排',stoppable:true,hasLast:true},
    {id:'done',label:'只读 已停止',stoppable:false,hasLast:true},
  ],stop:()=>assert.fail('Rendering must not stop a schedule'),openLast:()=>assert.fail('Rendering must not open a task')}));
  const markup=render(false);
  assert.match(markup,/&lt;test&gt;/);
  assert.equal((markup.match(/停止定时任务/g)??[]).length,1);
  assert.equal((markup.match(/查看上次任务/g)??[]).length,2);
  assert.equal((markup.match(/disabled=""/g)??[]).length,3);
  assert.doesNotMatch(render(true),/disabled|<test>/);
});


test('React Mock schedule form labels its input bounds and Observe review-only semantics',()=>{
  const markup=renderToStaticMarkup(createElement(ScheduleFormView,{
    fields:{prompt:'<markup>',seconds:'5',runs:'1',mode:'observe'},enabled:false,
    change:()=>assert.fail('Rendering must not change the schedule draft'),
  }));
  assert.match(markup,/for="schedule-prompt"/);
  assert.match(markup,/&lt;markup&gt;/);
  assert.match(markup,/min="5" max="86400"/);
  assert.match(markup,/min="1" max="8"/);
  assert.match(markup,/仅生成供人工复核的 Mock 提议，不执行任务/);
  assert.match(markup,/<button id="schedule-save" type="submit" disabled="">/);
});
