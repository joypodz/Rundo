import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {AcpV2PreviewSession,inspectAcpV2Preview} from '../packages/agent-drivers/src/acp-v2-preview.ts';
import {JsonLineRpc} from '../packages/agent-drivers/src/json-line-rpc.ts';

const directory=resolve('fixture-acp');
const features={version:2 as const,sessions:true,authenticationAdvertised:false};
test('ACP v2 contract distinguishes prompt insertion and unrelated foreground state',()=>{
  assert.throws(()=>new AcpV2PreviewSession(directory,{...features,authenticationAdvertised:true}),/拒绝/);
  const session=new AcpV2PreviewSession(directory,features);
  session.requestSession();
  session.acceptSession({sessionId:'ours'});
  assert.equal(session.observe('session/update',{sessionId:'another',update:{sessionUpdate:'state_update',state:'running'}}),false);
  assert.equal(session.observe('session/update',{sessionId:'ours',update:{sessionUpdate:'state_update',state:'idle'}}),true);
  assert.equal(session.snapshot().sessionStopReason,undefined);
  session.requestPrompt(randomUUID(),'synthetic');
  assert.throws(()=>session.requestPrompt(randomUUID(),'resend not safe'),/拒绝/);
  session.acceptPrompt({messageId:'accepted'});
  assert.equal(session.snapshot().phase,'accepted');
  assert.equal(session.snapshot().foreground,'idle');
  session.observe('session/update',{sessionId:'ours',update:{sessionUpdate:'state_update',state:'unknown',stopReason:'end_turn'}});
  assert.equal(session.snapshot().foreground,'unknown');
  assert.equal(session.snapshot().sessionStopReason,undefined);
  assert.throws(()=>session.requestCancel(),/拒绝/);
});

test('ACP v2 preview synthetic wire confirms foreground cancellation without reverse permissions',{timeout:5000},async t=>{
  const child=spawn(process.execPath,[fileURLToPath(new URL('./fixtures/acp-v2-session.mjs',import.meta.url))],{
    env:{},stdio:['pipe','pipe','ignore'],
  });
  const exit=once(child,'exit');
  let session:AcpV2PreviewSession|undefined;
  let running!:()=>void,stopped!:()=>void;
  const started=new Promise<void>(resolve=>{running=resolve;});
  const cancelled=new Promise<void>(resolve=>{stopped=resolve;});
  const rpc=new JsonLineRpc(child.stdout,child.stdin,'jsonrpc',(method,params)=>{
    if(!session?.observe(method,params))return;
    if(session.snapshot().foreground==='running')running();
    if(session.snapshot().sessionStopReason==='cancelled')stopped();
  });
  t.after(async()=>{rpc.close();if(child.exitCode===null&&child.signalCode===null)child.kill();await exit;});
  const capabilities=await inspectAcpV2Preview(rpc);
  assert.deepEqual(capabilities,features);
  session=new AcpV2PreviewSession(directory,capabilities);
  const open=session.requestSession();session.acceptSession(await rpc.invoke(open.method,open.params));
  const prompt=session.requestPrompt(randomUUID(),'synthetic ACP v2 turn');
  session.acceptPrompt(await rpc.invoke(prompt.method,prompt.params));
  await started;
  const cancel=session.requestCancel();
  assert.equal(session.snapshot().foreground,'running');
  await rpc.notify(cancel.method,cancel.params);
  await cancelled;
  assert.deepEqual(session.snapshot(),{phase:'accepted',sessionId:'fixture_acp_v2',messageId:'fixture_msg',
    foreground:'idle',sessionStopReason:'cancelled',cancellationRequested:true});
  rpc.close();assert.deepEqual(await exit,[0,null]);
});

test('ACP v2 preview does not silently downgrade or run a follow-on request',async()=>{
  const {PassThrough}=await import('node:stream');
  const stdout=new PassThrough(),stdin=new PassThrough();
  const used:string[]=[];
  stdin.on('data',value=>{
    const frame=JSON.parse(String(value));
    used.push(frame.method);
    stdout.write(JSON.stringify({jsonrpc:'2.0',id:frame.id,result:{protocolVersion:1,
      capabilities:{},info:{name:'fixture',version:'1'}}})+'\n');
  });
  const rpc=new JsonLineRpc(stdout,stdin);
  await assert.rejects(inspectAcpV2Preview(rpc),/拒绝/);
  await assert.rejects(rpc.invoke('session/new',{}),/关闭/);
  assert.deepEqual(used,['initialize']);
});
