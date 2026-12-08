import {previewControlPlane} from '../tests/helpers/server/preview-control-plane.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {sessionMcpRoutes} from '../tests/helpers/server/legacy-preview/session-mcp.ts';
import test from 'node:test';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';

const owner={tenant:'test',actor:'owner'};
const event={channel:'cli',installation:'test',thread:'proof',messageId:'1',text:'a private prompt'};
const init={jsonrpc:'2.0',id:1,method:'initialize',params:{
  protocolVersion:'2025-06-18',clientInfo:{name:'test',version:'1'},capabilities:{},
}};
test('MCP bridge binds initialization, sessions and observed task metadata to its authorized root',async t=>{
  const db=new Ledger(':memory:'),devices=new MockDevices(':memory:');
  t.after(()=>{devices.close();db.close();});
  const api=previewControlPlane(db,new MockDriver(),'mock',undefined,true);
  const root=api.receive(owner,event).task.id;
  await api.tick(owner,root);
  const granted=db.writeMockArtifact(owner,root,{requestId:randomUUID(),name:'allowed.log',text:'private artifact text'})!;
  db.writeMockArtifact(owner,root,{requestId:randomUUID(),name:'not-granted.log',text:'never visible'});
  const child=api.spawnMockChild(owner,root,{requestId:'one',prompt:'do not expose',artifactRefs:[granted.ref]})!.id;
  const unrelated=api.receive(owner,{...event,messageId:'2'}).task.id;
  const team2=api.receive({...owner,actor:'other'},{...event,messageId:'3'}).task.id;
  const app=makeApp(api,r=>r.headers.get('authorization')?{...owner,actor:r.headers.get('authorization')!}:undefined,devices);
  const request=(taskId:string,value:object,session?:string,actor='owner')=>app.request('/v1/mock/tasks/'+taskId+'/mcp',
    {method:'POST',headers:{authorization:actor,'content-type':'application/json',...(session?{'MCP-Session-Id':session}:{})},body:JSON.stringify(value)});
  assert.equal((await request(root,init,undefined,'')).status,401);
  const result=await request(root,init);
  assert.equal(result.status,200);
  const session=result.headers.get('MCP-Session-Id')!;
  assert.match(session,/^[a-f0-9]{64}$/);
  const list={jsonrpc:'2.0',id:2,method:'tools/list'};
  const before=await request(root,list,session);
  assert.equal(((await before.json()) as {error:{code:number}}).error.code,-32002);
  assert.equal((await request(root,{jsonrpc:'2.0',method:'notifications/initialized'},session)).status,202);
  assert.equal((await request(team2,list,session,'other')).status,404);
  assert.equal((await request(unrelated,list,session)).status,404);
  const names=await (await request(root,list,session)).json() as {result:{tools:Array<{name:string}>}};
  assert.deepEqual(names.result.tools.map(entry=>entry.name),['session_read','session_trace','session_await','session_inputs']);
  const read=(name:string,args:object)=>request(root,{jsonrpc:'2.0',id:3,method:'tools/call',params:{name,arguments:args}},session);
  const treeData=await (await read('session_read',{})).text();
  assert.match(treeData,new RegExp(child));
  assert.doesNotMatch(treeData,/private prompt|do not expose/);
  const outside=await read('session_trace',{id:unrelated});
  assert.equal(((await outside.json()) as {error:{code:number}}).error.code,-32004);
  const artifactReply=await (await read('session_inputs',{id:child})).text();
  assert.doesNotMatch(artifactReply,/private artifact text|not-granted|never visible/);
  const manifest=JSON.parse(JSON.parse(artifactReply).result.content[0].text);
  assert.deepEqual(manifest,{inputs:[{ref:granted.ref,name:'allowed.log',bytes:21}]});
  for(const id of [root,unrelated,team2]){
    assert.equal(((await (await read('session_inputs',{id})).json()) as {error:{code:number}}).error.code,-32004);
  }
  const snapshot=await read('session_await',{ids:[child],seconds:0});
  const content=await snapshot.json() as {result:{content:Array<{text:string}>}};
  assert.deepEqual(JSON.parse(content.result.content[0].text),{tasks:[{id:child,state:'queued'}],complete:false});
  assert.equal((await app.request('/v1/mock/tasks/'+root+'/mcp',{method:'DELETE',
    headers:{authorization:'owner','MCP-Session-Id':session}})).status,204);
  assert.equal((await request(root,list,session)).status,404);
});

test('opt-in Mock MCP write tools remain inside the tree; each child needs its own approval',async t=>{
  const db=new Ledger(':memory:'),devices=new MockDevices(':memory:');
  t.after(()=>{devices.close();db.close();});
  const driver=new MockDriver(),api=previewControlPlane(db,driver,'mock',undefined,true);
  const root=api.receive(owner,event).task.id;
  const unrelated=api.receive(owner,{...event,messageId:'another'}).task.id;
  await api.tick(owner,root);await api.tick(owner,unrelated);
  const app=makeApp(api,()=>owner,devices,undefined,undefined,true);
  const path='/v1/mock/tasks/'+root+'/mcp';
  const request=(body:object,headers:Record<string,string>={})=>app.request(path,{method:'POST',body:JSON.stringify(body),
    headers:{'content-type':'application/json',...headers}});
  const hello=await request(init);
  const headers={'MCP-Session-Id':hello.headers.get('MCP-Session-Id')!};
  await request({jsonrpc:'2.0',method:'notifications/initialized'},headers);
  const tool=async(name:string,args:object)=>await (await request({jsonrpc:'2.0',id:9,method:'tools/call',
    params:{name,arguments:args}},headers)).json() as {error?:{code:number};result?:{content:Array<{text:string}>}};
  const rid='815f8262-535f-41ae-b0a4-a15a9030152b';
  assert.equal((await tool('session_spawn',{parentId:unrelated,requestId:rid,prompt:'private'})).error?.code,-32004);
  const spawned=await tool('session_spawn',{parentId:root,requestId:rid,prompt:'private'});
  const child=JSON.parse(spawned.result!.content[0].text).childId;
  assert.equal(api.get(owner,child)?.approval?.state,'pending');
  assert.equal((await api.tick(owner,child))?.state,'queued');
  assert.equal(driver.starts,2); // Only the two roots ran; the tool cannot approve its child.
  assert.equal((await tool('session_send',{id:child,requestId:rid,text:'not yet'})).error?.code,-32009);
  assert.equal((await tool('session_close',{id:root})).error?.code,-32004);
  const stopped=await tool('session_close',{id:child});
  assert.deepEqual(JSON.parse(stopped.result!.content[0].text),{id:child,state:'cancelled'});
  assert.equal(api.get(owner,root)?.state,'running');
});

test('MCP revocation during waits or asynchronous scope checks never returns data or starts new work',{timeout:4000},async()=>{
  const root=randomUUID(),child=randomUUID();
  const nodes=[{id:root,depth:0,state:'running'},{id:child,depth:1,state:'queued'}];
  let now=1000,spawned=0,hook:(()=>void)|undefined,pending:Promise<typeof nodes>|undefined;
  const grantRead=Promise.withResolvers<void>(),grantReady=Promise.withResolvers<unknown[]>();
  const app=sessionMcpRoutes({
    ownsTask:()=>true,trace:()=>[],
    taskTree:()=>{hook?.();return pending??nodes;},
  },()=>owner,{
    spawnMockChild:()=>{spawned++;return undefined;},
    submitMockSteer:()=>undefined,
    cancel:async()=>undefined,
  },()=>now,()=>{grantRead.resolve();return grantReady.promise;});
  const path='/v1/mock/tasks/'+root+'/mcp';
  const post=(body:object,key?:string)=>app.request(path,{method:'POST',body:JSON.stringify(body),
    headers:{'content-type':'application/json',...(key?{'MCP-Session-Id':key}:{})}});
  const remove=(key:string)=>app.request(path,{method:'DELETE',headers:{'MCP-Session-Id':key}});
  const connect=async()=>{
    const key=(await post(init)).headers.get('MCP-Session-Id')!;
    assert.ok(key);
    await post({jsonrpc:'2.0',method:'notifications/initialized'},key);
    return key;
  };
  const tool=(key:string,name:string,args:object)=>post({jsonrpc:'2.0',id:9,method:'tools/call',params:{name,arguments:args}},key);
  const first=await connect();
  const waiting=Promise.withResolvers<void>();
  hook=waiting.resolve;
  const wait=tool(first,'session_await',{ids:[child],seconds:10});
  await waiting.promise;
  assert.equal((await remove(first)).status,204);
  const revoked=await wait;
  assert.equal(revoked.status,404);
  assert.doesNotMatch(await revoked.text(),new RegExp(child));

  const second=await connect();
  const reading=Promise.withResolvers<void>(),result=Promise.withResolvers<typeof nodes>();
  hook=reading.resolve;pending=result.promise;
  const spawn=tool(second,'session_spawn',{parentId:root,requestId:randomUUID(),prompt:'synthetic'});
  await reading.promise;
  now+=300_001;
  result.resolve(nodes);
  assert.equal((await spawn).status,404);
  assert.equal(spawned,0);
  hook=undefined;pending=undefined;
  const third=await connect();
  const late=tool(third,'session_inputs',{id:child});
  await grantRead.promise;
  assert.equal((await remove(third)).status,204);
  grantReady.resolve([{ref:'artifact://'+randomUUID(),name:'not-returned.log',bytes:4}]);
  const stopped=await late;
  assert.equal(stopped.status,404);
  assert.doesNotMatch(await stopped.text(),/not-returned/);
});
