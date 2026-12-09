import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import test from 'node:test';
import {JsonLineRpc} from '../../../packages/agent-drivers/src/transport/json-line-rpc.ts';
import {inspectCodexHandshake} from '../../../packages/agent-drivers/src/codex/probe.ts';
import {CodexReadOnlyRun} from '../../../packages/agent-drivers/src/codex/readonly-contract.ts';

const cwd=resolve('fixture-codex-workspace'),threadId=randomUUID(),turnId=randomUUID(),messageId=randomUUID();
const thread={
  thread:{id:threadId,cwd,ephemeral:true,path:null},cwd,approvalPolicy:'never',
  sandbox:{type:'readOnly',networkAccess:false},
};

test('Codex contract pins ephemeral thread and turn to read only with networking off',()=>{
  assert.throws(()=>new CodexReadOnlyRun('relative-cwd'),/拒绝/);
  const run=new CodexReadOnlyRun(cwd);
  assert.deepEqual(run.requestThread(),{
    method:'thread/start',params:{cwd,ephemeral:true,approvalPolicy:'never',sandbox:'read-only'},
  });
  for(const diff of [
    {approvalPolicy:'on-request'}, {sandbox:{type:'dangerFullAccess'}},
    {sandbox:{type:'readOnly',networkAccess:true}}, {cwd:cwd+'-elsewhere'},
    {thread:{...thread.thread,ephemeral:false}}, {thread:{...thread.thread,path:'/private/path'}},
  ]){
    assert.throws(()=>run.acceptThread({...thread,...diff}),/拒绝/);
    assert.throws(()=>run.requestTurn(messageId,'fixture input'),/拒绝/);
  }
  run.acceptThread(thread);
  const prepared=run.requestTurn(messageId,'fixture input');
  assert.deepEqual(prepared,{method:'turn/start',params:{threadId,clientUserMessageId:messageId,
    approvalPolicy:'never',sandboxPolicy:{type:'readOnly',networkAccess:false},
    input:[{type:'text',text:'fixture input',text_elements:[]}]}});
  // Timeout or lost reply never authorizes another start.
  assert.throws(()=>run.requestTurn(messageId,'fixture input'),/拒绝/);
  assert.throws(()=>run.requestInterrupt(),/拒绝/);
  run.acceptTurn({turn:{id:turnId,status:'inProgress',items:['fake sensitive content']}});
  assert.equal(run.observeCompleted({threadId:randomUUID(),turn:{id:turnId,status:'failed'}}),false);
  assert.equal(run.observeCompleted({threadId,turn:{id:randomUUID(),status:'interrupted'}}),false);
  assert.deepEqual(run.requestInterrupt(),{method:'turn/interrupt',params:{threadId,turnId}});
  assert.equal(run.snapshot().state,'running');
  assert.throws(()=>run.requestInterrupt(),/拒绝/);
  assert.equal(run.observeCompleted({threadId,turn:{id:turnId,status:'interrupted',items:['private text']}}),true);
  assert.deepEqual(run.snapshot(),{phase:'terminal',threadId,turnId,state:'cancelled',interruptRequested:true});
});

test('Codex contract reconciles a matching terminal frame that arrives before the turn acknowledgement',()=>{
  for(const seenId of [turnId,randomUUID()]){
    const run=new CodexReadOnlyRun(cwd);
    run.requestThread();run.acceptThread(thread);
    run.requestTurn(messageId,'fixture input');
    assert.equal(run.observeCompleted({threadId,turn:{id:seenId,status:'completed'}}),false);
    assert.equal(run.snapshot().state,undefined);
    run.acceptTurn({turn:{id:turnId,status:'inProgress'}});
    assert.equal(run.snapshot().state,seenId===turnId?'succeeded':'running');
  }
});


test('synthetic Codex wire proves matched interrupt acknowledgement without exposing payloads',{timeout:5000},async t=>{
  const child=spawn(process.execPath,[fileURLToPath(new URL('../../helpers/contract/codex-readonly.mjs',import.meta.url))],{
    env:{},stdio:['pipe','pipe','ignore'],
  });
  const exit=once(child,'exit');
  const run=new CodexReadOnlyRun(cwd);
  let finish!:()=>void;
  const finished=new Promise<void>(resolve=>{finish=resolve;});
  const rpc=new JsonLineRpc(child.stdout,child.stdin,'codex-app-server',(method,params)=>{
    if(method==='turn/completed'&&run.observeCompleted(params))finish();
  });
  t.after(async()=>{rpc.close();if(child.exitCode===null&&child.signalCode===null)child.kill();await exit;});
  await inspectCodexHandshake(rpc);
  const thread=run.requestThread();
  run.acceptThread(await rpc.invoke(thread.method,thread.params));
  const turn=run.requestTurn(messageId,'only a synthetic fixture');
  run.acceptTurn(await rpc.invoke(turn.method,turn.params));
  const status=run.requestStatus();
  assert.equal(run.acceptStatus(await rpc.invoke(status.method,status.params)),'running');
  const stop=run.requestInterrupt();
  assert.equal(run.snapshot().state,'running');
  await rpc.invoke(stop.method,stop.params);
  await finished;
  assert.equal(run.snapshot().state,'cancelled');
  assert.doesNotMatch(JSON.stringify(run.snapshot()),/fixture private text/);
  rpc.close();
  assert.deepEqual(await exit,[0,null]);
});


test('Codex Mock reconciliation reads bounded metadata for only the known turn, without opening or retrying work',()=>{
  const run=new CodexReadOnlyRun(cwd);
  run.requestThread();run.acceptThread(thread);
  run.requestTurn(messageId,'fixture only');
  assert.throws(()=>run.requestStatus(),/拒绝/);
  run.acceptTurn({turn:{id:turnId,status:'inProgress'}});
  assert.deepEqual(run.requestStatus(),{method:'thread/turns/list',
    params:{threadId,limit:3,sortDirection:'desc',itemsView:'notLoaded'}});
  assert.throws(()=>run.requestStatus(),/拒绝/);
  assert.equal(run.acceptStatus({data:[{id:randomUUID(),status:'completed'}]}),undefined);
  assert.equal(run.snapshot().state,'running');
  run.requestStatus();run.failStatus();
  assert.throws(()=>run.requestTurn(messageId,'never retry'),/拒绝/);
  run.requestStatus();
  assert.equal(run.observeCompleted({threadId,turn:{id:turnId,status:'interrupted'}}),true);
  assert.equal(run.acceptStatus({data:[{id:turnId,status:'inProgress',items:['ignored fixture body']}]}),'cancelled');
  assert.equal(run.snapshot().state,'cancelled');
  assert.throws(()=>run.requestStatus(),/拒绝/);
});
