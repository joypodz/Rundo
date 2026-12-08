import assert from 'node:assert/strict';
import test from 'node:test';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {InboxView} from '../src/web-inbox-view.ts';
import {PlanStepsView} from '../src/web-plan-view.ts';

test('React inbox renders ordered regions and actions as inert text without calling them',()=>{
  const render=renderToStaticMarkup(createElement(InboxView,{sections:[
    {key:'attention',title:'需要核对',rows:[
      {key:'plan',text:'待确认 <b>测试</b>',open:()=>assert.fail('Rendering must not open an item')},
      {key:'more',text:'还有待确认的计划。'},
    ]},
    {key:'running',title:'后台进行中',rows:[]},
    {key:'schedules',title:'定时巡检',summary:true,rows:[
      {key:'count',text:'1 项',open:()=>assert.fail('Rendering must not open schedules')},
    ]},
  ]}));
  assert.equal(render,'<h3>需要核对</h3><ul><li><button type="button">待确认 &lt;b&gt;测试&lt;/b&gt;</button></li><li>还有待确认的计划。</li></ul>'+
    '<h3>后台进行中</h3><ul></ul><h3>定时巡检</h3><button type="button">1 项</button>');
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
