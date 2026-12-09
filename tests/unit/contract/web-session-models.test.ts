import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import {webSessionModelsScript} from '../../helpers/web/agent/session-models.ts';

type Timer=()=>void|Promise<void>;
class FixtureNode{
  children:FixtureNode[]=[];
  private label='';
  hidden=false;
  disabled=false;
  fn?:Timer;
  get textContent():string{return this.label+this.children.map(x=>x.textContent).join(' ');}
  set textContent(text:string){this.label=text;this.children=[];}
  addEventListener(_action:string,fn:Timer){this.fn=fn;}
  append(node:FixtureNode){this.children.push(node);}
}
test('Web model view discards late or disconnected reads and cannot select or mutate models',async()=>{
  const id=randomUUID(),nodes=new Map<string,FixtureNode>(),timers=new Map<number,{fn:Timer;delay:number}>();
  const by=(name:string)=>{if(!nodes.has(name))nodes.set(name,new FixtureNode());return nodes.get(name)!;};
  let tick=0,calls=0,reply:undefined|Promise<Response>;
  const selected={id,state:'running',mockSessionModels:true};
  const target={value:id},scope={
    selected,target,token:'fixture-only-token',operation:undefined,AbortController,
    by,document:{createElement:()=>new FixtureNode()},path:(own:string)=>'/v1/tasks/'+own,
    setTimeout:(fn:Timer,delay:number)=>{timers.set(++tick,{fn,delay});return tick;},
    clearTimeout:(key:number)=>timers.delete(key),
    controls(){},fetch:async(url:string,config:RequestInit)=>{
      assert.equal(url,'/v1/tasks/'+id+'/mock-session-models');
      assert.equal(config.method,'GET');
      assert.equal(config.redirect,'error');
      assert.equal(config.credentials,'omit');
      calls++;
      assert.ok(reply);
      return reply;
    },
  };
  const controller=vm.runInNewContext(webSessionModelsScript+'\n({mockModelControls,clearMockModelView})',scope);
  scope.controls=()=>controller.mockModelControls(true);
  scope.controls();
  const panel=by('session-model-panel'),result=by('session-model-result');
  const body=(groups:unknown[],taskId=id)=>({mockOnly:true,source:'synthetic-acp-v2',readOnly:true,taskId,groups});
  const data=[
    {category:'model',name:'已公布模型',choices:[{name:'甲',current:true},{name:'乙',current:false}]},
    {category:'thought_level',name:'已公布档位',choices:[{name:'深入',current:true}]},
  ];
  const fire=async()=>await by('session-model-read').fn?.();
  const poll=async()=>{
    const timer=[...timers.entries()].find(([,t])=>t.delay===2500);
    assert.ok(timer);
    timers.delete(timer[0]);
    await timer[1].fn();
  };
  assert.equal(panel.hidden,false);
  reply=Promise.resolve(Response.json(body(data)));
  await fire();
  assert.match(result.textContent,/模型：.*当前：甲.*推理档位：.*当前：深入/);
  assert.equal(result.hidden,false);
  const changed=structuredClone(data);
  changed[0].choices[0].current=false;changed[0].choices[1].current=true;
  reply=Promise.resolve(Response.json(body(changed)));
  await poll();
  assert.match(result.textContent,/当前：乙/);
  reply=Promise.resolve(Response.json(body([])));
  await poll();
  assert.equal(result.hidden,true);
  assert.equal(result.textContent,'');
  assert.equal(timers.size,0);
  assert.equal(calls,3);

  // Explicitly changing selection while a response is queued cannot restore the old panel.
  const late=Promise.withResolvers<Response>();reply=late.promise;
  const pending=fire();
  target.value=randomUUID();scope.controls();
  late.resolve(Response.json(body(data)));await pending;
  assert.equal(panel.hidden,true);assert.equal(result.textContent,'');
  target.value=id;scope.controls();
  const wrongSession=Promise.resolve(Response.json(body(data,randomUUID())));
  reply=wrongSession;await fire();assert.equal(result.hidden,true);
  const hung=Promise.withResolvers<Response>();reply=hung.promise;
  const timebound=fire(),timeout=[...timers.entries()].find(([,t])=>t.delay===1750);
  assert.ok(timeout);timers.delete(timeout[0]);await timeout[1].fn();
  hung.resolve(Response.json(body(data)));await timebound;
  assert.equal(result.hidden,true);
  const lock=Promise.withResolvers<Response>();reply=lock.promise;
  const locking=fire();scope.token='';controller.clearMockModelView();scope.controls();
  lock.resolve(Response.json(body(data)));await locking;
  assert.equal(panel.hidden,true);assert.equal(result.textContent,'');
});
