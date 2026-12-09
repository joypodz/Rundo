import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import test from 'node:test';
import {JsonLineRpcRemoteError} from '../../../packages/agent-drivers/src/transport/json-line-rpc.ts';
import {classifyQoderInitializeFailure} from '../../../scripts/fixtures/qoder-initialize-outcome.ts';

test('Qoder offline proof requires explicit isolated mode and never accepts relative or extra arguments',async()=>{
  const script=fileURLToPath(new URL('../../../scripts/qoder-offline-initialize-proof.ts',import.meta.url));
  const run=(...args:string[])=>promisify(execFile)(process.execPath,[script,...args],{timeout:3500});
  assert.match((await run('--help')).stdout,/--isolated-runner.*--preflight/);
  for(const args of [
    [],['--archive','/tmp/pinned.tgz'],['--isolated-runner','--archive','pinned.tgz'],
    ['--isolated-runner','--preflight','additional'],
  ])await assert.rejects(run(...args),/用法/);
});

test('Qoder initialization diagnosis reports only fixed evidence categories',()=>{
  const empty={exited:false,stdoutObserved:false},observed={...empty,stdoutObserved:true};
  assert.equal(classifyQoderInitializeFailure(Error('模拟 RPC 等待超时'),empty),'no-stdout-before-deadline');
  assert.equal(classifyQoderInitializeFailure(Error('模拟 RPC 等待超时'),observed),'stdout-without-reply');
  assert.equal(classifyQoderInitializeFailure(Error('不受支持的 ACP 协议版本'),observed),'protocol-mismatch');
  assert.equal(classifyQoderInitializeFailure(new JsonLineRpcRemoteError(-32003),observed),'remote-rejected');
  assert.equal(classifyQoderInitializeFailure(Error('raw output private fixture'),{...empty,exited:true}),'subprocess-ended');
  assert.equal(classifyQoderInitializeFailure(Error('raw output private fixture'),empty),'protocol-unconfirmed');
});
