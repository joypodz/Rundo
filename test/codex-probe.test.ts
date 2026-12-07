import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {JsonLineRpc} from '../packages/agent-drivers/src/json-line-rpc.ts';
import {inspectCodexHandshake} from '../packages/agent-drivers/src/codex-probe.ts';

const fixture=fileURLToPath(new URL('./fixtures/codex-handshake.mjs',import.meta.url));
test('Codex wire handshake omits JSON-RPC header and sends initialized without opening a turn',{timeout:5000},async t=>{
  const child=spawn(process.execPath,[fixture],{env:{},stdio:['pipe','pipe','ignore']});
  const exit=once(child,'exit');
  const rpc=new JsonLineRpc(child.stdout,child.stdin,'codex-app-server');
  t.after(async()=>{rpc.close();if(child.exitCode===null&&child.signalCode===null)child.kill();await exit;});
  assert.deepEqual(await inspectCodexHandshake(rpc),{initialized:true,executionEnabled:false});
  // The fixture exits successfully only after receiving exactly the completion notification.
  assert.deepEqual(await exit,[0,null]);
});
