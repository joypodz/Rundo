import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {AcpV2PreviewSession,inspectAcpV2Preview} from '../../helpers/agent-drivers/acp-v2-preview.ts';
import {JsonLineRpc} from '../../../packages/agent-drivers/src/transport/json-line-rpc.ts';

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
  const child=spawn(process.execPath,[fileURLToPath(new URL('../../helpers/contract/acp-v2-session.mjs',import.meta.url))],{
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


test('ACP v2 resumes the same session without turning ambiguous prompt or old stop reason into new work',()=>{
  const session=new AcpV2PreviewSession(directory,features);
  session.requestSession();session.acceptSession({sessionId:'ours'});
  session.requestPrompt(randomUUID(),'synthetic disconnected request');
  assert.equal(session.requestResume(features).method,'session/resume');
  assert.equal(session.snapshot().foreground,'unknown');
  assert.throws(()=>session.acceptResume({}),/拒绝/);
  assert.equal(session.observe('session/update',{sessionId:'other',update:{sessionUpdate:'state_update',state:'idle'}}),false);
  assert.equal(session.observe('session/update',{sessionId:'ours',update:{sessionUpdate:'state_update',state:'idle',stopReason:'end_turn'}}),true);
  assert.throws(()=>session.acceptResume({sessionId:'other'}),/拒绝/);
  session.acceptResume({});
  assert.equal(session.snapshot().sessionStopReason,undefined);
  assert.equal(session.snapshot().messageId,undefined);
  assert.equal(session.snapshot().phase,'pending');
  assert.throws(()=>session.acceptPrompt({messageId:'late-old-connection'}),/拒绝/);
  assert.throws(()=>session.requestPrompt(randomUUID(),'do not resend'),/拒绝/);
  assert.deepEqual(session.requestResume(features),{method:'session/resume',params:{sessionId:'ours',cwd:directory,mcpServers:[]}});
  session.failResume();
  assert.equal(session.observe('session/update',{sessionId:'ours',update:{sessionUpdate:'state_update',state:'running'}}),false);
  assert.throws(()=>session.requestCancel(),/拒绝/);
  session.requestResume(features);
  session.observe('session/update',{sessionId:'ours',update:{sessionUpdate:'state_update',state:'running'}});
  session.acceptResume({});
  assert.deepEqual(session.requestCancel(),{method:'session/cancel',params:{sessionId:'ours'}});
});

test('ACP v2 resume expects current-state update before RPC reply and never sends a new prompt',async()=>{
  const {PassThrough}=await import('node:stream');
  const stdout=new PassThrough(),stdin=new PassThrough(),session=new AcpV2PreviewSession(directory,features);
  session.requestSession();session.acceptSession({sessionId:'same'});
  session.requestPrompt('initial-request','inert');
  session.acceptPrompt({messageId:'known'});
  const calls:string[]=[];
  const rpc=new JsonLineRpc(stdout,stdin,'jsonrpc',(method,params)=>{session.observe(method,params);});
  stdin.on('data',value=>{
    const request=JSON.parse(String(value));
    calls.push(request.method);
    assert.equal(request.method,'session/resume');
    assert.deepEqual(request.params,{sessionId:'same',cwd:directory,mcpServers:[]});
    stdout.write([
      {jsonrpc:'2.0',method:'session/update',params:{sessionId:'same',update:{sessionUpdate:'state_update',state:'requires_action'}}},
      {jsonrpc:'2.0',id:request.id,result:{}},
    ].map(x=>JSON.stringify(x)).join('\n')+'\n');
  });
  try{
    const request=session.requestResume(features);
    session.acceptResume(await rpc.invoke(request.method,request.params));
    assert.deepEqual(calls,['session/resume']);
    assert.equal(session.snapshot().foreground,'requires_action');
    assert.equal(session.snapshot().messageId,'known');
  }finally{rpc.close();}
});

test('ACP v2 model and reasoning config are independent projections of the current advertised values',()=>{
  const session=new AcpV2PreviewSession(directory,features);
  const model={configId:'provider_model',name:'模型',category:'model',type:'select',currentValue:'vendor/model',
    options:[{groupId:'catalog',name:'目录',options:[{value:'vendor/model',name:'模型甲',description:'private detail'}]}]};
  const reasoning={configId:'reasoning',name:'推理档位',category:'thought_level',type:'select',currentValue:'slow',
    options:[{value:'fast',name:'快速'}, {value:'slow',name:'深入'}]};
  const publish=(configOptions:unknown)=>session.observe('session/update',{sessionId:'fixture',
    update:{sessionUpdate:'config_option_update',configOptions}});
  session.requestSession();
  session.acceptSession({sessionId:'fixture',configOptions:[model,reasoning,
    {configId:'unknown',category:'speed',type:'boolean',currentValue:true}]});
  const catalog=session.modelCatalog();
  assert.equal(catalog.status,'available');
  assert.deepEqual(catalog.options.map(option=>option.category),['model','thought_level']);
  assert.doesNotMatch(JSON.stringify(catalog),/private detail|speed/);
  catalog.options.splice(0,2);
  assert.equal(session.modelCatalog().options.length,2);
  assert.equal(publish([reasoning]),true);
  assert.equal(session.modelCatalog().options.length,1); // Replacement, never merge.
  for(const invalid of [
    null,[{...model,id:'v1',configId:undefined}], [model,model], [{...reasoning,currentValue:'not-offered'}],
    [{...reasoning,options:[]}],[{...reasoning,options:[reasoning.options[0],reasoning.options[0]]}],
    [{...model,options:[model.options[0],{...model.options[0],groupId:'duplicate-choice'}]}],
    [{...model,options:[model.options[0],reasoning.options[0]]}],
  ]){
    publish(invalid);
    assert.deepEqual(session.modelCatalog(),{source:'acp-v2-session',status:'unavailable',options:[]});
  }
  publish([model]);
  session.requestResume(features);
  assert.equal(session.modelCatalog().status,'unavailable');
  assert.equal(publish([reasoning]),false);
  assert.equal(session.observe('session/update',{sessionId:'fixture',update:{sessionUpdate:'state_update',state:'idle'}}),true);
  session.acceptResume({});
  assert.deepEqual(session.modelCatalog(),{source:'acp-v2-session',status:'empty',options:[]});
});
