import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Ledger,MockDevices,MockPairing} from '../packages/db/src/index.ts';
import {ControlPlane} from '../apps/server/src/control-plane.ts';
import {makeApp} from '../apps/server/src/app.ts';
import {MockDriver} from '../packages/agent-drivers/src/mock.ts';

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
