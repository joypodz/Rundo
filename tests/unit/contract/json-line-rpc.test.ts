import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {PassThrough} from 'node:stream';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {inspectAcpV1} from '../../../packages/agent-drivers/src/acp/probe.ts';
import {JsonLineRpc} from '../../../packages/agent-drivers/src/transport/json-line-rpc.ts';

test('JSONL fixture transports partial frames, times out, and refuses reverse permissions',async t=>{
  const fixture=fileURLToPath(new URL('../../helpers/contract/json-line-agent.mjs',import.meta.url));
  const child=spawn(process.execPath,[fixture],{stdio:['pipe','pipe','ignore'],env:{}});
  const exited=once(child,'exit');
  const rpc=new JsonLineRpc(child.stdout,child.stdin);
  t.after(async()=>{rpc.close();if(child.exitCode===null&&child.signalCode===null)child.kill();await exited;});
  assert.deepEqual(await rpc.invoke('fixture/echo',{value:'测试'}),{echo:'测试'});
  await assert.rejects(rpc.invoke('fixture/silent',{},25),/超时/);
  assert.deepEqual(await rpc.invoke('fixture/echo',{value:'next'}),{echo:'next'});
  await assert.rejects(rpc.invoke('fixture/reverse',{}),/已关闭/);
  await assert.rejects(rpc.invoke('fixture/echo',{}),/已关闭/);
});

test('JSONL refuses malformed, oversized or non-UTF-8 frames without echoing data',async()=>{
  for(const bytes of [Buffer.alloc(65_537,0x20),Buffer.from([0xff,10]),Buffer.from('not-json\n')]){
    const incoming=new PassThrough(),outgoing=new PassThrough();
    outgoing.resume();
    const rpc=new JsonLineRpc(incoming,outgoing);
    const result=rpc.invoke('fixture/echo',{value:'not echoed'});
    incoming.write(bytes);
    await assert.rejects(result,err=>err instanceof Error&&err.message==='模拟 RPC 已关闭');
  }
});


test('ACP initialization negotiates only the supported version without enabling permissions',async t=>{
  const fixture=fileURLToPath(new URL('../../helpers/contract/json-line-agent.mjs',import.meta.url));
  const connection=(...args:string[])=>{
    const child=spawn(process.execPath,[fixture,...args],{stdio:['pipe','pipe','ignore'],env:{}});
    const exited=once(child,'exit'),rpc=new JsonLineRpc(child.stdout,child.stdin);
    t.after(async()=>{rpc.close();if(child.exitCode===null&&child.signalCode===null)child.kill();await exited;});
    return rpc;
  };
  assert.deepEqual(await inspectAcpV1(connection()),{
    protocolVersion:1,declared:{loadSession:true,image:true,audio:false,embeddedContext:false},
    authenticationOffered:true,executionEnabled:false,
  });
  const other=connection('--unsupported');
  await assert.rejects(inspectAcpV1(other),/不受支持/);
  await assert.rejects(other.invoke('fixture/echo',{}),/已关闭/);
});
