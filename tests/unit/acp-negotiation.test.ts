import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {test} from 'vitest';
import {probeAcpNegotiation} from '../../packages/agent-drivers/src/acp/negotiation.ts';
import {JsonLineRpc} from '../../packages/agent-drivers/src/transport/json-line-rpc.ts';

function wire(reply:unknown){
  const incoming=new PassThrough(),outgoing=new PassThrough();
  const calls:{id:number;method:string;params:Record<string,unknown>}[]=[];
  const rpc=new JsonLineRpc(incoming,outgoing);
  outgoing.on('data',data=>{
    const request=JSON.parse(String(data));
    calls.push(request);
    incoming.write(JSON.stringify({jsonrpc:'2.0',id:request.id,result:reply})+'\n');
  });
  return {rpc,calls};
}

test('ACP v2 discovery is initialize-only and does not echo offered auth or agent metadata',async t=>{
  const {rpc,calls}=wire({protocolVersion:2,capabilities:{session:{},other:'private data'},
    info:{name:'restricted-vendor-fixture',version:'test-version'},authMethods:[{id:'synthetic-auth',secret:'never echo'}]});
  t.onTestFinished(()=>rpc.close());
  assert.deepEqual(await probeAcpNegotiation(rpc),{wireVersion:2,sessionDeclaration:'declared',
    authenticationAdvertised:true,authenticationVerified:false,executionEnabled:false});
  assert.deepEqual(calls.map(x=>x.method),['initialize']);
  assert.equal(calls[0]?.params.protocolVersion,2);
  assert.deepEqual(calls[0]?.params.capabilities,{});
});

test('a legacy reply is evidence of v1 only and no automatic second exchange occurs',async t=>{
  const {rpc,calls}=wire({protocolVersion:1,agentCapabilities:{loadSession:true},authMethods:[]});
  t.onTestFinished(()=>rpc.close());
  assert.deepEqual(await probeAcpNegotiation(rpc),{wireVersion:1,sessionDeclaration:'legacy',
    authenticationAdvertised:false,authenticationVerified:false,executionEnabled:false});
  assert.deepEqual(calls.map(x=>x.method),['initialize']);
});

test('v2 without a session capability does not claim it, invalid protocol closes the transport',async t=>{
  const {rpc}=wire({protocolVersion:2,capabilities:{},info:{name:'fixture',version:'1'}});
  t.onTestFinished(()=>rpc.close());
  assert.equal((await probeAcpNegotiation(rpc)).sessionDeclaration,'not-declared');
  const bad=wire({protocolVersion:7,diagnostics:'private raw result'});
  t.onTestFinished(()=>bad.rpc.close());
  await assert.rejects(probeAcpNegotiation(bad.rpc),/不支持的 ACP 握手版本/);
  await assert.rejects(bad.rpc.invoke('initialize',{}),/已关闭/);
  assert.equal(bad.calls.length,1);
});
