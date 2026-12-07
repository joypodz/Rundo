import assert from 'node:assert/strict';
import test from 'node:test';
import {Ledger,MockDevices} from '../packages/db/src/index.ts';
import {MockDriver} from '../packages/agent-drivers/src/mock.ts';
import {ControlPlane} from '../apps/server/src/control-plane.ts';
import {makeApp} from '../apps/server/src/app.ts';

const owner={tenant:'test',actor:'owner'};
const event={channel:'cli',installation:'test',thread:'proof',messageId:'1',text:'a private prompt'};
const init={jsonrpc:'2.0',id:1,method:'initialize',params:{
  protocolVersion:'2025-06-18',clientInfo:{name:'test',version:'1'},capabilities:{},
}};
test('MCP bridge binds initialization, sessions and observed task metadata to its authorized root',async t=>{
  const db=new Ledger(':memory:'),devices=new MockDevices(':memory:');
  t.after(()=>{devices.close();db.close();});
  const api=new ControlPlane(db,new MockDriver(),'mock',undefined,true);
  const root=api.receive(owner,event).task.id;
  await api.tick(owner,root);
  const child=api.spawnMockChild(owner,root,{requestId:'one',prompt:'do not expose'})!.id;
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
  assert.deepEqual(names.result.tools.map(entry=>entry.name),['session_read','session_trace','session_await']);
  const read=(name:string,args:object)=>request(root,{jsonrpc:'2.0',id:3,method:'tools/call',params:{name,arguments:args}},session);
  const treeData=await (await read('session_read',{})).text();
  assert.match(treeData,new RegExp(child));
  assert.doesNotMatch(treeData,/private prompt|do not expose/);
  const outside=await read('session_trace',{id:unrelated});
  assert.equal(((await outside.json()) as {error:{code:number}}).error.code,-32004);
  const snapshot=await read('session_await',{ids:[child],seconds:0});
  const content=await snapshot.json() as {result:{content:Array<{text:string}>}};
  assert.deepEqual(JSON.parse(content.result.content[0].text),{tasks:[{id:child,state:'queued'}],complete:false});
  assert.equal((await app.request('/v1/mock/tasks/'+root+'/mcp',{method:'DELETE',
    headers:{authorization:'owner','MCP-Session-Id':session}})).status,204);
  assert.equal((await request(root,list,session)).status,404);
});
