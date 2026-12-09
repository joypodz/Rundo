import type {ObserveProposalProps} from '../../helpers/web/schedule/observe-proposal-view.ts';
import type {ScheduleSnapshotProps} from '../../helpers/web/schedule/snapshot-view.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {readPostgresScheduleSnapshotFlag} from '../../helpers/server/postgres-preview-config.ts';
import {webTaskScheduleScript} from '../../helpers/web/schedule/controls.ts';

test('read-only schedule snapshots are an explicit PostgreSQL-only capability',()=>{
  assert.equal(readPostgresScheduleSnapshotFlag('postgres',{}),false);
  assert.equal(readPostgresScheduleSnapshotFlag('sqlite',{RUNDO_MOCK_PG_SCHEDULE_SNAPSHOTS:'0'}),false);
  assert.equal(readPostgresScheduleSnapshotFlag('postgres',{RUNDO_MOCK_PG_SCHEDULE_SNAPSHOTS:'1'}),true);
  assert.throws(()=>readPostgresScheduleSnapshotFlag('sqlite',{RUNDO_MOCK_PG_SCHEDULE_SNAPSHOTS:'1'}),/仅用于/);
  assert.throws(()=>readPostgresScheduleSnapshotFlag('postgres',{RUNDO_MOCK_PG_SCHEDULE_SNAPSHOTS:'true'}),/0 或 1/);
});

class Element{
  readonly tag:string;
  children:Element[]=[];
  hidden=false;disabled=false;value='';
  private text='';
  constructor(tag:string){this.tag=tag;}
  get textContent(){return this.text;}
  set textContent(value:string){this.text=value;this.children=[];}
  append(entry:Element){this.children.push(entry);}
  addEventListener(){/* no real DOM operations in the fixture */}
}

for(const react of [false,true])
test('Web PostgreSQL snapshots reject execution, late data and duplicates with '+(react?'React view':'source fallback'),async()=>{
  const elements=new Map<string,Element>();
  const by=(id:string)=>{if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id)!;};
  const calls:string[]=[],payload={v:1,mockOnly:true,readOnly:true,executable:false,hasMore:false,snapshots:[
    {id:randomUUID(),mode:'observe',state:'scheduled',issuedRuns:0,maxRuns:2,expired:true},
  ]};
  let response:unknown=payload;
  let rendered:string[]=[];
  const context=vm.createContext({by,operation:undefined,inboxView:react,rundoInboxView:{mountScheduleSnapshots(){
    return {render(view:ScheduleSnapshotProps){rendered=Array.from(view.rows);}};
  }},token:'fixture-token',uuid:/^[0-9a-f-]{36}$/,
    document:{createElement:(tag:string)=>new Element(tag)},
    request(_run:unknown,path:string){
      calls.push(path);
      return path==='/v1/mock/capabilities'?{mode:'mock-only',realProviders:false,storage:'postgres',
        local:{schedules:false,scheduleSnapshots:true}}:response;
    },
  });
  const api=vm.runInContext(webTaskScheduleScript+'\n({listSchedules,resetSchedules,scheduleControls,renderScheduleSnapshots})',context);
  await api.listSchedules(new AbortController(),true);
  api.scheduleControls(true);
  assert.deepEqual(calls,['/v1/mock/capabilities','/v1/mock/schedule-snapshots']);
  assert.equal(by('schedule-form').hidden,true);
  assert.equal(by('schedule-save').disabled,true);
  assert.equal(by('schedule-snapshot-panel').hidden,false);
  const shown=()=>react?rendered:by('schedule-snapshot-items').children.map(x=>x.textContent);
  const records=shown();
  assert.deepEqual(records,['观察 · 快照已过期 · 0/2 次']);
  assert.ok(by('schedule-snapshot-items').children.every(x=>x.children.length===0));
  assert.throws(()=>api.renderScheduleSnapshots({...payload,snapshots:[...payload.snapshots,...payload.snapshots]}),/schedule snapshot/);
  assert.deepEqual(shown(),records);
  assert.throws(()=>api.renderScheduleSnapshots({...payload,executable:true}),/schedule snapshot/);
  assert.deepEqual(shown(),records);

  const delayed=Promise.withResolvers<unknown>();response=delayed.promise;
  const stale=api.listSchedules(new AbortController(),true);
  await Promise.resolve();
  api.resetSchedules();
  vm.runInContext("token='new-fixture-token';",context);
  delayed.resolve(payload);
  await assert.rejects(stale,/stale schedule/);
  assert.equal(by('schedule-snapshot-panel').hidden,true);
  assert.deepEqual(shown(),[]);
});


test('Mock Observe reload and lock fence inactive dismiss callbacks and delayed replies',async()=>{
  const elements=new Map<string,Element>();
  const by=(id:string)=>{if(!elements.has(id))elements.set(id,new Element(id));return elements.get(id)!;};
  const id=randomUUID(),scheduleId=randomUUID(),row={id,scheduleId,run:1,suggestion:'<strong>private fixture</strong>'};
  const basis={mockOnly:true,executed:false,hasMore:false};
  let response:unknown={...basis,proposals:[row]};
  let presented:ObserveProposalProps|undefined,ignored=0,observeStarted:(()=>void)|undefined;
  type Api={listSchedules(run:AbortController,check:boolean):Promise<unknown>;scheduleControls(ready:boolean):void;resetSchedules():void};
  let api:Api;
  const context=vm.createContext({by,token:'old-fixture',operation:undefined,inboxView:true,
    rundoInboxView:{mountObserveProposals(){return {render(view:ObserveProposalProps){presented=view;}};}},
    uuid:/^[a-f0-9-]{36}$/,document:{createElement:(tag:string)=>new Element(tag)},
    async act(work:(run:AbortController)=>unknown){try{return await work(new AbortController());}finally{api.scheduleControls(true);}},
    async request(_run:unknown,path:string,method='GET'){
      if(path==='/v1/mock/capabilities')return {mode:'mock-only',realProviders:false,storage:'sqlite',local:{schedules:true}};
      if(path==='/v1/mock/schedules')return {schedules:[]};
      if(path==='/v1/mock/observe-proposals'){observeStarted?.();return response;}
      assert.equal(path,'/v1/mock/observe-proposals/'+id+'/dismiss');assert.equal(method,'POST');
      ignored++;response={...basis,proposals:[]};return {id,dismissed:true};
    },
  });
  api=vm.runInContext(webTaskScheduleScript+'\n({listSchedules,resetSchedules,scheduleControls})',context) as Api;
  const run=new AbortController();
  const load=async()=>{await api.listSchedules(run,true);api.scheduleControls(true);};
  const view=()=>{assert.ok(presented);return presented;};
  await load();
  assert.deepEqual(JSON.parse(JSON.stringify(view().rows)),[{id,suggestion:row.suggestion}]);
  assert.equal(view().dismissEnabled,true);
  const replaced=view().dismiss;
  await load();await replaced(id);assert.equal(ignored,0);
  response={...basis,proposals:[row,row]};
  await assert.rejects(load(),/proposals/);
  assert.equal(view().rows.length,0);
  response={...basis,proposals:[row]};await load();
  const stale=view().dismiss;
  const delayed=Promise.withResolvers<unknown>(),started=Promise.withResolvers<void>();
  response=delayed.promise;observeStarted=started.resolve;
  const read=api.listSchedules(run,true);await started.promise;observeStarted=undefined;
  api.resetSchedules();vm.runInContext("token='new-fixture';",context);
  delayed.resolve({...basis,proposals:[row]});
  await assert.rejects(read,/stale observe/);
  await stale(id);assert.equal(ignored,0);
  assert.equal(view().rows.length,0);
  response={...basis,proposals:[row]};await load();
  await view().dismiss(id);
  assert.equal(ignored,1);
  assert.equal(view().rows.length,0);
  assert.equal(view().loaded,true);
});
