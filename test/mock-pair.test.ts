import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Ledger,MockDevices,MockPairing} from '../packages/db/src/index.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';

const who={tenant:'t',actor:'owner'},secret=randomBytes(32).toString('hex');
const base={v:1 as const,nodeId:'node'};
test('wrong attempt budget and single-use redemption survive restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-pair-')),path=join(dir,'pair.sqlite');
  let now=1000,pair=new MockPairing(path,secret,()=>now);
  t.after(async()=>{pair.close();await rm(dir,{recursive:true,force:true});});
  const issued=pair.request(who,{...base,op:'issue'});
  assert.equal(issued.kind,'issued');
  if(issued.kind!=='issued')throw Error('not issued');
  assert.match(issued.code,/^[0-9]{6}$/);
  assert.equal(pair.request(who,{...base,op:'issue'}).kind,'refused');
  const redeem={...base,op:'redeem' as const,code:issued.code,challengeId:issued.challengeId};
  assert.equal(pair.request({...who,actor:'other'},redeem).kind,'refused');
  assert.equal(pair.request({...who,tenant:'other'},redeem).kind,'refused');
  const wrong={...redeem,code:issued.code==='000000'?'000001':'000000'};
  for(let i=0;i<4;i++)assert.equal(pair.request(who,wrong).kind,'refused');
  pair.close();pair=new MockPairing(path,secret,()=>now);
  assert.equal(pair.request(who,wrong).kind,'refused');
  assert.equal(pair.request(who,redeem).kind,'refused');
  now+=120_000;
  const after=pair.request(who,{...base,op:'issue'});
  if(after.kind!=='issued')throw Error('not issued');
  assert.equal(pair.request(who,redeem).kind,'refused');
  const fresh={...redeem,code:after.code,challengeId:after.challengeId};
  assert.deepEqual(pair.request(who,fresh),{kind:'paired',nodeId:base.nodeId});
  pair.close();pair=new MockPairing(path,secret,()=>now);
  assert.equal(pair.request(who,fresh).kind,'refused');
  assert.deepEqual(pair.request(who,{...base,op:'status'}),{kind:'status',paired:true});
  assert.deepEqual(pair.request({...who,actor:'other'},{...base,op:'status'}),{kind:'status',paired:false});
});

test('preview pairing route rejects unscoped payloads and caps outstanding records',async t=>{
  const ledger=new Ledger(':memory:'),pair=new MockPairing(':memory:',secret);
  t.after(()=>{pair.close();ledger.close();});
  const plane=new ControlPlane(ledger,new MockDriver(),'mock');
  const app=makeApp(plane,req=>req.headers.get('authorization')==='owner'?who:undefined,undefined,undefined,pair);
  const post=(body:unknown,authorization='owner')=>app.request('/v1/mock/pair',{method:'POST',
    headers:{authorization,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post({...base,op:'issue'},'')).status,401);
  assert.equal((await post({...base,op:'issue',tenant:'forged'})).status,400);
  assert.equal((await post({...base,op:'issue',v:2})).status,400);
  for(let i=0;i<16;i++){
    const response=await post({...base,op:'issue',nodeId:'node-'+i});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
  }
  assert.equal((await post({...base,op:'issue'})).status,429);
});

test('optional device binding gate cannot be satisfied by another owner or a leased sibling',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-pair-gate-')),path=join(dir,'paired.sqlite');
  const pair=new MockPairing(path,secret),device=new MockDevices(path,()=>1000,true);
  t.after(async()=>{device.close();pair.close();await rm(dir,{recursive:true,force:true});});
  const register={...base,op:'register' as const,requestId:randomUUID()};
  const other={...who,actor:'other'};
  assert.throws(()=>device.request(who,register),/unpaired/);
  const issued=pair.request(other,{...base,op:'issue'});
  assert.equal(issued.kind,'issued');
  if(issued.kind!=='issued')throw Error('not issued');
  const redeem={...base,op:'redeem' as const,challengeId:issued.challengeId,code:issued.code};
  assert.equal(pair.request(who,redeem).kind,'refused');
  assert.equal(pair.request(other,redeem).kind,'paired');
  assert.throws(()=>device.request(who,register),/unpaired/);
  const {leaseId}=device.request(other,register);
  assert.ok(leaseId);
  assert.throws(()=>device.request({...other,tenant:'foreign'},{...base,leaseId,op:'resume',after:0}),/unpaired/);
  assert.throws(()=>device.request(other,{...base,nodeId:'sibling',leaseId,op:'resume',after:0}),/unpaired/);
  assert.deepEqual(device.request(other,{...base,leaseId,op:'resume',after:0}),{v:1,nextAfter:0,events:[]});
});

test('scoped pair revocation consumes pending codes and old leases permanently, even after re-pairing',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-unpair-')),path=join(dir,'pair.sqlite');
  const ledger=new Ledger(path);
  const pair=new MockPairing(path,secret,()=>1_000),device=new MockDevices(path,()=>1_000,true);
  t.after(async()=>{device.close();pair.close();ledger.close();await rm(dir,{recursive:true,force:true});});
  const issue=(principal=who,nodeId=base.nodeId)=>{
    const issued=pair.request(principal,{...base,nodeId,op:'issue'});
    if(issued.kind!=='issued')throw Error('not issued');
    return {...base,nodeId,op:'redeem' as const,challengeId:issued.challengeId,code:issued.code};
  };
  const revoke={...base,op:'revoke' as const};
  const other={tenant:'t',actor:'other'};
  const original=issue(),elsewhere=issue(other),sibling=issue(who,'sibling');
  assert.deepEqual(pair.request(who,revoke),{kind:'revoked',revoked:true});
  assert.deepEqual(pair.request(who,revoke),{kind:'revoked',revoked:false});
  assert.equal(pair.request(who,original).kind,'refused');
  assert.equal(pair.request(other,elsewhere).kind,'paired');
  assert.equal(pair.request(who,sibling).kind,'paired');
  assert.equal(pair.request(who,issue()).kind,'paired');
  const register={...base,op:'register' as const,requestId:randomUUID()};
  const old=device.request(who,register).leaseId!;
  const foreign=device.request(other,register).leaseId!;
  assert.notEqual(old,foreign);
  assert.deepEqual(device.request(who,{...base,op:'status',leaseId:old,seq:1,state:'idle'}),
    {v:1,ack:1,duplicate:false});
  assert.deepEqual(device.idleNodes(who),[base.nodeId]);
  const {task}=ledger.receive(who,{channel:'cli',installation:'fixture',thread:'local',
    messageId:randomUUID(),text:'synthetic fixture'},'preview-mock');
  const offer={...base,taskId:task.id,requestId:randomUUID()};
  const offered=device.offer(who,offer);
  assert.deepEqual(pair.request(who,revoke),{kind:'revoked',revoked:true});
  const resume={...base,op:'resume' as const,leaseId:old,after:0};
  assert.throws(()=>device.request(who,resume),/unpaired/);
  assert.deepEqual(device.idleNodes(who),[]);
  assert.equal(pair.request(who,sibling).kind,'refused');
  assert.deepEqual(pair.request(who,{...base,nodeId:'sibling',op:'status'}),{kind:'status',paired:true});
  assert.deepEqual(device.request(other,{...resume,leaseId:foreign}),{v:1,nextAfter:0,events:[]});
  assert.equal(pair.request(who,issue()).kind,'paired');
  const fresh=device.request(who,register).leaseId!;
  assert.notEqual(fresh,old);
  assert.throws(()=>device.request(who,resume),/offline/);
  assert.deepEqual(device.request(who,{...resume,leaseId:fresh}),{v:1,nextAfter:0,events:[]});
  assert.deepEqual(device.offer(who,offer),{...offered,duplicate:true});
  assert.throws(()=>device.request(who,{...base,leaseId:fresh,op:'offer_ack',offerId:offered.id}),/offer_unavailable/);
});

test('device grants are restricted to one binding, rotate durably and never store the bearer',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-device-grant-')),path=join(dir,'fixture.sqlite');
  let now=1000,pair=new MockPairing(path,secret,()=>now);
  t.after(async()=>{pair.close();await rm(dir,{recursive:true,force:true});});
  assert.equal(pair.issueDeviceGrant(who,base.nodeId),undefined);
  const issued=pair.request(who,{...base,op:'issue'});
  if(issued.kind!=='issued')throw Error('not issued');
  const redeem=pair.request(who,{...base,op:'redeem',challengeId:issued.challengeId,code:issued.code});
  assert.equal(redeem.kind,'paired');
  assert.equal(pair.issueDeviceGrant({...who,actor:'other'},base.nodeId),undefined);
  const first=pair.issueDeviceGrant(who,base.nodeId)!;
  assert.deepEqual(pair.authorizeDeviceGrant(first.token),{...who,nodeId:base.nodeId});
  const changed=first.token.slice(0,-1)+(first.token.endsWith('a')?'b':'a');
  assert.equal(pair.authorizeDeviceGrant(changed),undefined);
  const second=pair.issueDeviceGrant(who,base.nodeId)!;
  assert.equal(pair.authorizeDeviceGrant(first.token),undefined);
  pair.close();pair=new MockPairing(path,secret,()=>now);
  assert.deepEqual(pair.authorizeDeviceGrant(second.token),{...who,nodeId:base.nodeId});
  const {DatabaseSync}=await import('node:sqlite');
  const read=new DatabaseSync(path);
  try{
    const row=read.prepare('SELECT * FROM mock_device_grants').get();
    assert.equal(row?.hash instanceof Uint8Array,true);
    assert.doesNotMatch(JSON.stringify(row),new RegExp(second.token.split('.')[2]));
  }finally{read.close();}
  now=second.expiresAt;
  assert.equal(pair.authorizeDeviceGrant(second.token),undefined);
  const third=pair.issueDeviceGrant(who,base.nodeId)!;
  assert.equal(pair.request(who,{...base,op:'revoke'}).kind,'revoked');
  assert.equal(pair.authorizeDeviceGrant(third.token),undefined);
});

test('inventory only lists the owner’s paired nodes and current connection state',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-pair-inventory-')),path=join(dir,'paired.sqlite');
  let now=1000;
  const ledger=new Ledger(path,()=>now),pair=new MockPairing(path,secret,()=>now),device=new MockDevices(path,()=>now);
  t.after(async()=>{device.close();pair.close();ledger.close();await rm(dir,{recursive:true,force:true});});
  const app=makeApp(new ControlPlane(ledger,new MockDriver(),'preview-mock'),req=>{
    const actor=req.headers.get('authorization');
    return actor?{...who,actor}:undefined;
  },device,undefined,pair);
  const endpoint='/v1/mock/pair/nodes';
  const read=async(actor=who.actor)=>{
    const response=await app.request(endpoint,{headers:{authorization:actor}});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    return response.json();
  };
  const state=(state:string)=>({v:1,mockOnly:true,nodes:[{nodeId:base.nodeId,state}]});
  const register={...base,op:'register' as const,requestId:randomUUID()};
  device.request(who,{...register,nodeId:'not-paired'});
  assert.equal((await app.request(endpoint)).status,401);
  assert.deepEqual(await read(),{v:1,mockOnly:true,nodes:[]});
  const issued=pair.request(who,{...base,op:'issue'});
  if(issued.kind!=='issued')throw Error('not issued');
  assert.equal(pair.request(who,{...base,op:'redeem',challengeId:issued.challengeId,code:issued.code}).kind,'paired');
  assert.deepEqual(await read(),state('offline'));
  const {leaseId}=device.request(who,register);
  assert.ok(leaseId);
  assert.deepEqual(await read(),state('connected'));
  device.request(who,{...base,op:'status',leaseId,seq:1,state:'idle'});
  assert.deepEqual(await read(),state('idle'));
  device.request(who,{...base,op:'status',leaseId,seq:2,state:'busy'});
  assert.deepEqual(await read(),state('busy'));
  assert.deepEqual(await read('other'),{v:1,mockOnly:true,nodes:[]});
  now+=180_000;
  assert.deepEqual(await read(),state('offline'));
  assert.equal(pair.request(who,{...base,op:'revoke'}).kind,'revoked');
  assert.deepEqual(await read(),{v:1,mockOnly:true,nodes:[]});
});
