import type {ScheduleSnapshotProps} from '../apps/web/src/web-schedule-snapshot-view.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {randomUUID} from 'node:crypto';
import {readPostgresScheduleSnapshotFlag} from '../apps/server/src/storage.ts';
import {webTaskScheduleScript} from '../apps/web/src/web-task-schedule.ts';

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
  const context=vm.createContext({by,inboxView:react,rundoInboxView:{mountScheduleSnapshots(){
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
