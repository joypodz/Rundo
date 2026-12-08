import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {webTaskTimelineScript} from '../apps/web/src/web-task-timeline.ts';

class Node {
  id='';
  open=false;
  children:Node[]=[];
  private text='';
  readonly tag:string;
  constructor(tag:string){this.tag=tag;}
  get textContent(){return this.text;}
  set textContent(value:string){this.text=value;this.children=[];}
  append(node:Node){this.children.push(node);}
}

test('Web timeline folds recorded phases, preserves valid replay, and never renders task content',()=>{
  const box=new Node('section');
  const callbacks=vm.runInNewContext(webTaskTimelineScript+'\n({recordTimeline,clearTimeline})',{
    by:(id:string)=>id==='web-timeline'?box:new Node('fixture'),
    token:'',document:{createElement:(tag:string)=>new Node(tag)},
  });
  const observed=[
    {seq:1,kind:'snapshot',state:'queued',prompt:'private-not-shown'},
    {seq:2,kind:'approval',state:'pending'},
    {seq:3,kind:'approval',state:'approved'},
    {seq:4,kind:'state',state:'submitting'},
    {seq:5,kind:'state',state:'running'},
    {seq:6,kind:'thought',state:'private-not-shown'},
    {seq:7,kind:'state',state:'cancel_requested'},
  ];
  callbacks.recordTimeline('one',observed);
  assert.deepEqual(box.children.map(n=>n.children[0].textContent),[
    '恢复快照 · 已排队（1 条）','审批 · 已批准（2 条）','执行 · 正在执行（2 条）','取消 · 已请求取消，尚未确认停止（1 条）',
  ]);
  assert.ok(box.children.every(n=>n.tag==='details'&&!n.open));
  box.children[1].open=true;
  callbacks.recordTimeline('one',[observed[2],{seq:8,kind:'state',state:'cancelled'}]);
  assert.equal(box.children[1].open,true);
  assert.equal(box.children.at(-1)?.children[0].textContent,'结束 · 已取消（1 条）');
  assert.deepEqual(box.children[1].children[1].children.map(n=>n.textContent),['#2 待审批','#3 已批准']);
  assert.doesNotMatch(JSON.stringify(box),/private-not-shown/);
  callbacks.recordTimeline('two',[{seq:2,kind:'state',state:'queued'}]);
  assert.deepEqual(box.children.map(n=>n.children[0].textContent),['接单 · 已排队（1 条）']);
  assert.equal(box.children[0].open,false);
  callbacks.clearTimeline();
  assert.deepEqual(box.children,[]);
});

test('React bridge receives scoped, bounded and inert display chunks and clears before scope changes',()=>{
  const box=new Node('section'),actions:string[]=[],frames:unknown[]=[];
  const callbacks=vm.runInNewContext(webTaskTimelineScript+'\n({recordTimeline,clearTimeline})',{
    by:(id:string)=>id==='web-timeline'?box:new Node('fixture'),token:'',
    rundoInboxView:{mountTimeline(element:Node){
      assert.equal(element,box);
      return {render(value:unknown){actions.push('render');frames.push(structuredClone(value));},clear(){actions.push('clear');}};
    }},
    document:{createElement(){assert.fail('React mount must own the timeline DOM');}},
  });
  const input=Array.from({length:55},(_,i)=>({seq:i+1,kind:'state',state:'running',externalId:'private-id',text:'private-text'}));
  callbacks.recordTimeline('first',input);
  const expected={phase:'执行',rows:input.slice(5).map(({seq})=>({seq,label:'正在执行'}))};
  assert.deepEqual(frames[0],[expected]);
  callbacks.recordTimeline('first',[{seq:55,kind:'state',state:'failed'},{seq:56,kind:'unknown',state:'running'}]);
  assert.deepEqual(frames[1],[expected]);
  callbacks.recordTimeline('second',[{seq:1,kind:'state',state:'queued'}]);
  assert.deepEqual(frames[2],[{phase:'接单',rows:[{seq:1,label:'已排队'}]}]);
  callbacks.clearTimeline();
  assert.deepEqual(actions,['clear','render','render','clear','render','clear']);
  assert.doesNotMatch(JSON.stringify(frames),/private-id|private-text|first|second/);
});
