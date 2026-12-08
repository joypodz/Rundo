import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {mockChildLogRoutes} from '../tests/helpers/server/legacy-preview/mock-child-log.ts';
import {webChildLogScript} from '../apps/web/src/web-child-log.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {Ledger} from '../packages/db/src/index.ts';

const who={tenant:'fixture',actor:'owner'};

test('SQLite child log requires original Mock execution and owner and emits no task data',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  const plane=new ControlPlane(ledger,new MockDriver(),'preview-mock',undefined,true);
  const root=plane.receive(who,{channel:'cli',installation:'fixture',thread:'private-thread',
    messageId:randomUUID(),text:'private parent prompt'}).task.id;
  await plane.tick(who,root);
  const child=plane.spawnMockChild(who,root,{requestId:randomUUID(),prompt:'private child prompt'})!.id;
  const app=makeApp(plane,req=>{
    const actor=req.headers.get('authorization');return actor?{...who,actor}:undefined;
  });
  const endpoint='/v1/mock/tasks/'+child+'/child-log';
  const get=(path:string,actor='owner')=>app.request(path,{headers:{authorization:actor}});
  assert.equal((await get(endpoint)).status,404);
  const gate=plane.get(who,child)!.approval!;
  plane.approve(who,child,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
  await plane.tick(who,child);
  const attached=plane.get(who,child)!.externalId!;
  assert.ok(attached);
  assert.equal((await app.request(endpoint)).status,401);
  assert.equal((await get(endpoint,'other')).status,404);
  assert.equal((await get('/v1/mock/tasks/'+root+'/child-log')).status,404);
  assert.equal((await get(endpoint+'?after=9007199254740992')).status,400);
  assert.equal((await get(endpoint+'?after=1.0')).status,400);
  const response=await get(endpoint);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  const body=await response.json() as {entries:Array<{seq:number;code:string}>;nextAfter:number};
  assert.deepEqual(body.entries.map(r=>r.code),['queued','review-wait','review-approved','attaching','running']);
  for(const privateValue of [root,child,attached,'private-thread','private child prompt',gate.actionDigest])
    assert.ok(!JSON.stringify(body).includes(privateValue));
  const continued=await get(endpoint+'?after='+body.nextAfter);
  assert.deepEqual(await continued.json(),{v:1,synthetic:true,entries:[],nextAfter:body.nextAfter,hasMore:false});
  const childDetail=await get('/v1/tasks/'+child);
  assert.equal((await childDetail.json() as {mockChildLog?:boolean}).mockChildLog,true);
});

test('synthetic child log projection limits pages, rejects bad continuity and excludes extra fields',async()=>{
  const id=randomUUID();
  let corrupt=false;
  const app=mockChildLogRoutes(()=>who,(_actor,_id,after)=>Array.from({length:21},(_,i)=>({
    seq:after+i+(corrupt?2:1),kind:'state',state:'running',text:'DO NOT EXPOSE',
  })));
  const page=await app.request('/v1/mock/tasks/'+id+'/child-log?after=3');
  const value=await page.json() as {entries:Array<{seq:number;code:string}>;hasMore:boolean;nextAfter:number};
  assert.equal(value.entries.length,20);
  assert.deepEqual(value.entries[0],{seq:4,code:'running'});
  assert.equal(value.nextAfter,23);assert.equal(value.hasMore,true);
  assert.doesNotMatch(JSON.stringify(value),/DO NOT EXPOSE/);
  corrupt=true;
  assert.equal((await app.request('/v1/mock/tasks/'+id+'/child-log?after=23')).status,409);
});

test('Web child log drops a late scope, rejects forged codes and uses original cursor',async()=>{
  type Element={hidden?:boolean;disabled?:boolean;textContent?:string};
  const elements=new Map<string,Element>(),requests:string[]=[];
  const by=(id:string)=>{if(!elements.has(id))elements.set(id,{});return elements.get(id)!;};
  const first=Promise.withResolvers<unknown>(),tasks:Array<Promise<unknown>>=[first.promise,
    Promise.resolve({v:1,synthetic:true,entries:[{seq:1,code:'running',text:'not rendered'}],nextAfter:1,hasMore:false}),
    Promise.resolve({v:1,synthetic:true,entries:[{seq:2,code:'<script>'}],nextAfter:2,hasMore:false}),
    Promise.resolve({v:1,synthetic:true,entries:[{seq:2,code:'success'}],nextAfter:2,hasMore:false})];
  const context=vm.createContext({by,AbortController,setTimeout,clearTimeout,token:'fixture-one',target:{value:'first'},
    selected:{id:'first',mockChildLog:true},fetch(url:string){
      requests.push(url);const body=tasks.shift();return Promise.resolve({ok:true,json:()=>body});
    },
  });
  const api=vm.runInContext(webChildLogScript+'\n({readChildLog,clearChildLog})',context);
  const stale=api.readChildLog();
  api.clearChildLog();
  vm.runInContext("token='fixture-two'; target.value='second'; selected={id:'second',mockChildLog:true};",context);
  await api.readChildLog();
  first.resolve({v:1,synthetic:true,entries:[{seq:1,code:'failure'}],nextAfter:1,hasMore:false});
  await stale;
  assert.equal(by('child-log-records').textContent,'#1 已确认原 Mock 执行');
  await api.readChildLog();
  assert.equal(by('child-log-records').textContent,'#1 已确认原 Mock 执行');
  await api.readChildLog();
  assert.equal(by('child-log-records').textContent,'#1 已确认原 Mock 执行\n#2 Mock 已确认完成');
  assert.deepEqual(requests.map(path=>path.split('/tasks/').at(-1)),[
    'first/child-log?after=0','second/child-log?after=0','second/child-log?after=1','second/child-log?after=1']);
  api.clearChildLog();
  assert.equal(by('child-log-records').textContent,'');
  assert.equal(by('child-log').hidden,true);
});
