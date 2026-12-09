import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import test from 'node:test';
import {inspectSealedCodexSignedOut} from '../../helpers/agent-drivers/codex-sealed-account-probe.ts';
import {JsonLineRpc} from '../../../packages/agent-drivers/src/transport/json-line-rpc.ts';

function fixture(response:unknown,failed=false){
  const input=new PassThrough(),output=new PassThrough(),messages:unknown[]=[];
  const rpc=new JsonLineRpc(input,output,'codex-app-server');
  output.on('data',raw=>{
    const message=JSON.parse(String(raw));
    messages.push(message);
    input.write(JSON.stringify(failed?{id:message.id,error:response}:{id:message.id,result:response})+'\n');
  });
  return {rpc,messages};
}

test('sealed account proof sends only an explicit no-refresh read and exposes fixed status',async t=>{
  const {rpc,messages}=fixture({account:null,userId:null,workspaceRouting:null,requiresOpenaiAuth:true});
  t.after(()=>rpc.close());
  assert.deepEqual(await inspectSealedCodexSignedOut(rpc),{accountStatus:'signed-out',requiresOpenaiAuth:true,
    refreshed:false,executionEnabled:false});
  assert.deepEqual(messages,[{id:1,method:'account/read',params:{refreshToken:false}}]);
});

test('sealed account proof refuses identity, routing, unknown fields and invalid status without echoing data',async t=>{
  const base={account:null,requiresOpenaiAuth:true};
  for(const value of [
    {...base,account:{type:'chatgpt',email:'generated-private-fixture'}},
    {...base,userId:'generated-private-fixture'}, {...base,workspaceRouting:{backendOrigin:'generated-private-fixture'}},
    {...base,unknown:'generated-private-fixture'}, {...base,requiresOpenaiAuth:'generated-private-fixture'},
    {requiresOpenaiAuth:true},
  ]){
    const {rpc,messages}=fixture(value);
    t.after(()=>rpc.close());
    await assert.rejects(inspectSealedCodexSignedOut(rpc),error=>{
      assert.match(String(error),/账户状态未通过校验/);
      assert.doesNotMatch(String(error),/generated-private-fixture/);
      return true;
    });
    await assert.rejects(rpc.invoke('account/read',{refreshToken:false}),/已关闭/);
    assert.equal(messages.length,1);
  }
});

test('an unimplemented account read stops the transport instead of attempting login or another endpoint',async t=>{
  const {rpc,messages}=fixture({code:-32601,message:'generated-private-fixture'},true);
  t.after(()=>rpc.close());
  await assert.rejects(inspectSealedCodexSignedOut(rpc),/不支持只读账户状态/);
  await assert.rejects(rpc.invoke('account/read',{refreshToken:false}),/已关闭/);
  assert.equal(messages.length,1);
});
