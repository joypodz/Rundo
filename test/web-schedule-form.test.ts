import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import type {ScheduleFormFields,ScheduleFormProps} from '../apps/web/src/web-schedule-form-view.ts';
import {webTaskScheduleScript} from '../apps/web/src/web-task-schedule.ts';

for(const react of [false,true])
test('SQLite Mock schedule form preserves retry identity, invalidates edited drafts and clears on lock: '+(react?'React':'source'),async()=>{
  type Action=(event:{preventDefault():void})=>unknown;
  const elements=new Map<string,{value:string;disabled:boolean;hidden:boolean;textContent:string;actions:Map<string,Action>;addEventListener:(key:string,fn:Action)=>void;append:()=>void}>();
  function by(id:string){
    let element=elements.get(id);
    if(!element){const actions=new Map<string,Action>();element={value:'',disabled:false,hidden:false,textContent:'',actions,append(){},
      addEventListener(key,fn){actions.set(key,fn);}};elements.set(id,element);}
    return element;
  }
  const posts:{requestId:string;mode:string;prompt:string;intervalSeconds:number;maxRuns:number}[]=[];
  let presented:ScheduleFormProps|undefined,rejectPost=true;
  let hold:{started:()=>void;resume:Promise<void>}|undefined;
  type Api={listSchedules(run:AbortController,check:boolean):Promise<unknown>;resetSchedules():void;scheduleControls(ready:boolean):void};
  let api:Api;
  const context=vm.createContext({by,token:'synthetic-owner',operation:undefined,inboxView:react,
    rundoInboxView:{mountScheduleForm(){return {render(view:ScheduleFormProps){presented=view;}};}},
    document:{createElement:()=>({textContent:''})},crypto:{randomUUID},uuid:/^[a-f0-9-]{36}$/,
    async act(work:(run:AbortController)=>unknown){try{return await work(new AbortController());}finally{api.scheduleControls(true);}},
    async request(_run:AbortController,path:string,method='GET',body?:typeof posts[number]){
      if(path==='/v1/mock/capabilities')return {mode:'mock-only',realProviders:false,storage:'sqlite',local:{schedules:true}};
      if(path==='/v1/mock/observe-proposals')return {mockOnly:true,executed:false,hasMore:false,proposals:[]};
      assert.equal(path,'/v1/mock/schedules');
      if(method==='GET')return {schedules:[]};
      assert.equal(method,'POST');assert.ok(body);posts.push(body);
      if(hold){const gate=hold;hold=undefined;gate.started();await gate.resume;}
      if(rejectPost)throw Error('lost Mock response');
      return {synthetic:true};
    },
  });
  api=vm.runInContext(webTaskScheduleScript+'\n({listSchedules,resetSchedules,scheduleControls})',context) as Api;
  const send=()=>by('schedule-form').actions.get('submit')!({preventDefault(){}});
  const ids={prompt:'schedule-prompt',seconds:'schedule-seconds',runs:'schedule-runs',mode:'schedule-mode'};
  const edit=(key:keyof ScheduleFormFields,value:string)=>{
    if(react){assert.ok(presented);presented.change(key,value);}
    else{const field=by(ids[key]);field.value=value;field.actions.get('input')!({preventDefault(){}});}
  };
  const value=(key:keyof ScheduleFormFields)=>react?presented?.fields[key]:by(ids[key]).value;
  api.resetSchedules();
  await api.listSchedules(new AbortController(),true);api.scheduleControls(true);
  edit('prompt','synthetic proposal');edit('mode','observe');edit('seconds','4');
  await send();assert.equal(posts.length,0);
  edit('seconds','5');await assert.rejects(async()=>send(),/lost Mock response/);
  await assert.rejects(async()=>send(),/lost Mock response/);
  assert.equal(posts[0]!.requestId,posts[1]!.requestId);
  assert.equal(posts[0]!.mode,'observe');
  edit('prompt','different');edit('prompt','synthetic proposal');
  await assert.rejects(async()=>send(),/lost Mock response/);
  assert.notEqual(posts[1]!.requestId,posts[2]!.requestId);
  rejectPost=false;
  await send();
  assert.equal(posts[2]!.requestId,posts[3]!.requestId);
  assert.equal(value('prompt'),'');assert.equal(value('seconds'),'5');
  edit('prompt','original work');
  const started=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
  hold={started:started.resolve,resume:resume.promise};
  const pending=send();await started.promise;
  edit('prompt','new draft');
  resume.resolve();await pending;assert.equal(value('prompt'),'new draft');
  const lockStarted=Promise.withResolvers<void>(),lockResume=Promise.withResolvers<void>();
  hold={started:lockStarted.resolve,resume:lockResume.promise};
  const unlockRace=send();await lockStarted.promise;
  api.resetSchedules();vm.runInContext("token='another-synthetic-owner'",context);
  lockResume.resolve();await unlockRace;
  assert.equal(value('prompt'),'');assert.equal(value('seconds'),'60');assert.equal(value('mode'),'readonly');
});
