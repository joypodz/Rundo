import assert from 'node:assert/strict';
import test from 'node:test';
import {MockSandboxProvider} from '../packages/agent-drivers/src/mock-sandbox.ts';
import type {SandboxExecRequest, SandboxProvider} from '../packages/protocol/src/sandbox.ts';

const owner={tenant:'fixture',actor:'owner',leaseId:'lease-1'};
const options={mode:'writable',ttlMs:100} as const;
const fixture=()=>{
  let now=10;
  const provider:SandboxProvider=new MockSandboxProvider(()=>now);
  return {provider,setTime(value:number){now=value;}};
};

test('sandbox fixture pauses, resumes only for the exact lease and revokes prior handles',async()=>{
  const {provider}=fixture();
  const scope={...owner};
  const original=await provider.create(scope,options);
  scope.tenant='wrong';
  const path='out/synthetic.bin';
  const bytes=new Uint8Array([0,255,4]);
  await original.writeFile(path,bytes);
  bytes[0]=5;
  (await original.readFile(path))[1]=0;
  await assert.rejects(provider.resume(owner,original.id),/没有可继续/);
  await original.pause();
  await assert.rejects(original.readFile(path),/状态不允许/);
  await assert.rejects(original.exec({operation:'fixture-status'}),/状态不允许/);
  await assert.rejects(original.writeFile(path,bytes),/状态不允许/);
  for(const ownerVariant of [scope,{...owner,actor:'other'},{...owner,leaseId:'lease-2'}]){
    await assert.rejects(provider.resume(ownerVariant,original.id),/没有可继续/);
  }
  const resumed=await provider.resume(owner,original.id);
  assert.deepEqual(await resumed.readFile(path),new Uint8Array([0,255,4]));
  await assert.rejects(original.destroy(),/状态不允许/);
  await assert.rejects(original.pause(),/状态不允许/);
  assert.deepEqual(await resumed.exec({operation:'fixture-status',timeoutMs:1}),
    {exitCode:0,stdout:'synthetic status only',stderr:'',mockOnly:true});
  await resumed.destroy();
  await resumed.destroy();
  await assert.rejects(resumed.readFile(path),/状态不允许/);
  await assert.rejects(provider.resume(owner,original.id),/没有可继续/);
});

test('readonly fixture cannot write and exec accepts only the synthetic status request',async()=>{
  const {provider}=fixture();
  const instance=await provider.create(owner,{...options,mode:'read-only'});
  await assert.rejects(instance.writeFile('fixture.txt',new Uint8Array()),/只读/);
  for(const request of [
    {operation:'run'}, {operation:'fixture-status',approvalRef:'fixture'},
    {operation:'fixture-status',timeoutMs:0}, {operation:'fixture-status',timeoutMs:5001},
    {operation:'fixture-status',cwd:'fixture'}, {operation:'fixture-status',env:{}},
  ]){
    await assert.rejects(instance.exec(request as SandboxExecRequest),/不执行任意命令/);
  }
  await instance.pause();
  const resumed=await provider.resume(owner,instance.id);
  assert.equal(resumed.mode,'read-only');
  await assert.rejects(resumed.writeFile('fixture.txt',new Uint8Array()),/只读/);
  await resumed.pause();
  await resumed.destroy();
  await assert.rejects(provider.resume(owner,instance.id),/没有可继续/);
});

test('fixture paths and payload limits are enforced without replacing previous files on rejection',async()=>{
  const {provider}=fixture();
  const instance=await provider.create(owner,options);
  for(const path of ['','/out','../out','a/../out','a//out','a/./b','c:out','a\\b','a/aux.txt','a/nul','a/end.','a/H','a/'+ 'b'.repeat(65)]){
    await assert.rejects(instance.writeFile(path,new Uint8Array()),/无效模拟沙盒路径/);
    await assert.rejects(instance.readFile(path),/无效模拟沙盒路径/);
  }
  await assert.rejects(instance.writeFile('too-large',new Uint8Array(16385)),/过大/);
  for(let i=0;i<3;i++)await instance.writeFile('chunk'+i,new Uint8Array(16384).fill(i));
  await instance.writeFile('last',new Uint8Array(14848).fill(9));
  await assert.rejects(instance.writeFile('last',new Uint8Array(14849)),/超出限额/);
  assert.equal((await instance.readFile('last'))[0],9);
  for(let i=0;i<4;i++)await instance.writeFile('empty'+i,new Uint8Array());
  await assert.rejects(instance.writeFile('ninth',new Uint8Array()),/超出限额/);
  await instance.writeFile('last',new Uint8Array([66]));
  assert.deepEqual(await instance.readFile('last'),new Uint8Array([66]));
});

test('lease clock, duplicate creation, capacity, reclamation and independent tenants fail closed',async()=>{
  const {provider,setTime}=fixture();
  for(const ttlMs of [0,1.5,Infinity,180001])await assert.rejects(provider.create(owner,{...options,ttlMs}),/参数无效/);
  await assert.rejects(provider.create({...owner,leaseId:'invalid/id'},options),/作用域无效/);
  const original=await provider.create(owner,options);
  await assert.rejects(provider.create(owner,options),/租约已登记/);
  const sibling=await provider.create({...owner,tenant:'separate'},options);
  await original.writeFile('result',new Uint8Array([6]));
  await assert.rejects(sibling.readFile('result'),/不存在/);
  for(let i=0;i<14;i++)await provider.create({...owner,leaseId:'sibling-'+i},options);
  await assert.rejects(provider.create({...owner,leaseId:'overflow'},options),/已达限额/);
  await original.pause();
  setTime(110);
  await assert.rejects(provider.resume(owner,original.id),/没有可继续/);
  await original.destroy();
  setTime(109);
  await assert.rejects(provider.create(owner,options),/时间无效/);
  setTime(110);
  const replacement=await provider.create(owner,options);
  assert.notEqual(replacement.id,original.id);
  await assert.rejects(replacement.readFile('result'),/不存在/);
});

test('only one fixture handle can resume a paused lease',async()=>{
  const {provider}=fixture();
  const sandbox=await provider.create(owner,options);
  await sandbox.pause();
  const results=await Promise.allSettled([provider.resume(owner,sandbox.id),provider.resume(owner,sandbox.id)]);
  assert.deepEqual(results.map(result=>result.status),['fulfilled','rejected']);
});
