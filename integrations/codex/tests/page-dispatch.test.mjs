import test from 'node:test';
import assert from 'node:assert/strict';
import {pageDispatch,validDispatchText} from '../src/page-dispatch.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('page tool never writes tasks and old calls cannot stage a draft after deactivation',async()=>{
  let live=false,mode,shown;
  const updates=[],registered=[];
  const api={registerTool(tool,{signal}){registered.push({tool,signal});}};
  const view=pageDispatch({modelContext:()=>api,eligible:()=>live,onMode:m=>mode=m,onDraft:t=>shown=t,
    updateContext:params=>updates.push(params)});
  view.sync();assert.equal(registered.length,0);
  live=true;view.sync();await tick();assert.equal(mode,'native');
  const [{tool,signal}]=registered;
  assert.equal(tool.name,'rundo_dispatch');
  assert.deepEqual(Object.keys(tool.inputSchema.properties),['text']);
  assert.equal((await tool.execute({text:'x',approve:true})).state,'invalid');
  assert.equal((await tool.execute({text:'字'.repeat(2001)})).state,'invalid');
  assert.equal((await tool.execute({text:'a'},{signal:AbortSignal.abort()})).state,'unavailable');
  assert.equal((await tool.execute({text:'  交给 Rundo 核对当前改动  '})).state,'draft_pending_confirmation');
  assert.equal((await tool.execute({text:'交给 Rundo 核对当前改动'})).state,'draft_pending_confirmation');
  assert.equal((await tool.execute({text:'其他任务'})).state,'draft_exists');
  assert.equal(shown,'交给 Rundo 核对当前改动');
  assert.equal(view.consume(),'交给 Rundo 核对当前改动');
  assert.equal(view.consume(),undefined);
  assert.equal((await tool.execute({text:'新草稿'})).state,'draft_pending_confirmation');
  live=false;view.sync();await tick();
  assert.ok(signal.aborted);assert.equal(shown,undefined);assert.deepEqual(updates.at(-1),{content:[]});
  live=true;view.sync();await tick();
  assert.equal((await tool.execute({text:'旧回调'})).state,'unavailable');
  assert.equal((await registered.at(-1).tool.execute({text:'此页的新草稿'})).state,'draft_pending_confirmation');
  assert.equal(view.consume(),'此页的新草稿');
});

test('missing or rejected WebMCP cannot activate; closing during registration is safe',async()=>{
  let mode,registered,finish,live=true;
  const api={registerTool(tool){registered=tool;return new Promise(resolve=>finish=resolve);}};
  const view=pageDispatch({modelContext:()=>api,eligible:()=>live,onMode:m=>mode=m,onDraft:assert.fail,updateContext:assert.fail});
  view.sync();assert.equal(mode,'pending');
  live=false;view.sync();finish();await tick();
  assert.equal((await registered.execute({text:'stale'})).state,'unavailable');
  for(const model of [undefined,{registerTool(){throw Error('unsupported');}}]){
    const absent=pageDispatch({modelContext:()=>model,eligible:()=>true,onMode:m=>mode=m,onDraft:assert.fail,updateContext:assert.fail});
    absent.sync();await tick();assert.equal(mode,'unsupported');
  }
  assert.equal(validDispatchText('hi\0'),undefined);
  assert.equal(validDispatchText('\ud800'),undefined);
});
