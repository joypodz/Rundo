import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {JsonLineRpc} from '../../../packages/agent-drivers/src/transport/json-line-rpc.ts';
import {inspectCodexHandshake,inspectCodexModelCatalog} from '../../../packages/agent-drivers/src/codex/probe.ts';

const fixture=fileURLToPath(new URL('../../helpers/contract/codex-handshake.mjs',import.meta.url));
test('Codex wire handshake omits JSON-RPC header and sends initialized without opening a turn',{timeout:5000},async t=>{
  const child=spawn(process.execPath,[fixture],{env:{},stdio:['pipe','pipe','ignore']});
  const exit=once(child,'exit');
  const rpc=new JsonLineRpc(child.stdout,child.stdin,'codex-app-server');
  t.after(async()=>{rpc.close();if(child.exitCode===null&&child.signalCode===null)child.kill();await exit;});
  assert.deepEqual(await inspectCodexHandshake(rpc),{initialized:true,executionEnabled:false});
  // The fixture exits successfully only after receiving exactly the completion notification.
  assert.deepEqual(await exit,[0,null]);
});

const modelFixture=fileURLToPath(new URL('../../helpers/contract/codex-model-list.mjs',import.meta.url));
async function discoverFixture(scenario:string){
  const child=spawn(process.execPath,[modelFixture,scenario],{env:{},stdio:['pipe','pipe','ignore']});
  const exit=once(child,'exit');
  const rpc=new JsonLineRpc(child.stdout,child.stdin,'codex-app-server');
  try{
    await inspectCodexHandshake(rpc);
    return await inspectCodexModelCatalog(rpc);
  }finally{
    rpc.close();
    assert.deepEqual(await exit,[0,null]);
  }
}
test('Codex model discovery stays on the initialized connection and separates reported reasoning choices',{timeout:5000},async()=>{
  const catalog=await discoverFixture('available');
  assert.deepEqual(catalog,{source:'codex-app-server',status:'available',executionEnabled:false,models:[
    {id:'model-a',model:'vendor/model-a',displayName:'Model A',isDefault:true,
      reasoningEfforts:['balanced','deep_future'],defaultReasoningEffort:'balanced'},
    {id:'model-b',model:'model-b',displayName:'Model B',isDefault:false,
      reasoningEfforts:[],defaultReasoningEffort:null},
  ]});
  assert.doesNotMatch(JSON.stringify(catalog),/private fixture|page-1|hidden-fixture/);
});
test('Codex model discovery distinguishes empty and unsupported, and refuses conflicting or unbounded metadata',{timeout:10000},async()=>{
  for(const status of ['empty','unsupported'])assert.deepEqual(await discoverFixture(status),{
    source:'codex-app-server',status,executionEnabled:false,models:[],
  });
  for(const [scenario,error] of [['bad-effort',/档位/],['ambiguous-default',/默认模型/],['oversized',/分页/],
    ['repeat-cursor',/游标重复/],['duplicate-conflict',/冲突/],['capped',/超过分页上限/]] as const)
    await assert.rejects(discoverFixture(scenario),error);
});
