import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {MockHostedLeases} from '../apps/server/src/cloud-runner/mock-leases.ts';
import {MockHostedProvision} from '../apps/server/src/cloud-runner/mock-provision.ts';
import {proposeHostedPlan} from '../apps/server/src/cloud-runner/policy.ts';

const who={tenant:'fixture',actor:'owner'},d=(c:string)=>c.repeat(64);
const base={principal:who,agentId:'fixed-mock',workspaceId:'isolated',templateId:'pinned'};
const policy={...base,revision:d('a'),imageDigest:d('b'),allowInteractive:false,limits:{seconds:60,maxCredits:120},creditsPerSecond:2};
const intent={...base,taskId:'fixture1',taskDigest:d('c'),cause:'schedule',mode:'readonly',limits:{seconds:60,maxCredits:120}};
const plan=proposeHostedPlan(intent,policy);
const approval={actionDigest:plan.actionDigest,decision:'approve',validUntil:60_000};
const observation={actionDigest:plan.actionDigest,imageDigest:plan.imageDigest,workspaceId:plan.workspaceId,
  mode:'readonly',network:'none',credentials:'none',snapshot:'none',expiresAt:58_000};

test('approved fixture starts once with no network or secrets, and expires at observed deadline',async t=>{
  const path=join(await mkdtemp(join(tmpdir(),'rundo-provision-')),'ledger.sqlite');
  const first=new DatabaseSync(path),second=new DatabaseSync(path);
  t.after(async()=>{first.close();second.close();await rm(join(path,'..'),{recursive:true,force:true});});
  let now=1000,calls=0;
  const leases=new MockHostedLeases(first,()=>now);
  const lease=leases.acquire(who,intent,policy,approval);
  const pending=Promise.withResolvers<object>();
  const provider=new MockHostedProvision(first,async(request,signal)=>{
    calls++;
    assert.deepEqual(request,{templateId:'pinned',imageDigest:d('b'),actionDigest:plan.actionDigest,workspaceId:'isolated',
      mode:'readonly',timeoutMs:60_000,expiresBy:61_000,allowInternetAccess:false,network:{allowPublicTraffic:false}});
    assert.equal(signal.aborted,false);
    return pending.promise;
  },()=>now);
  const restarted=new MockHostedProvision(second,async()=>{throw Error('must not recreate');},()=>now);
  const launch=provider.provision(who,lease.id,intent,policy,approval);
  assert.deepEqual(await restarted.provision(who,lease.id,intent,policy,approval),{state:'starting'});
  assert.equal(restarted.observe({...who,actor:'other'},lease.id),undefined);
  await assert.rejects(restarted.provision({...who,actor:'other'},lease.id,intent,policy,approval));
  pending.resolve({resourceId:'fixture_resource',observation});
  assert.deepEqual(await launch,{state:'ready',resourceId:'fixture_resource'});
  assert.deepEqual(restarted.observe(who,lease.id),{state:'ready',resourceId:'fixture_resource'});
  now=58_000;
  assert.deepEqual(restarted.observe(who,lease.id),{state:'review'});
  assert.equal(calls,1);
});

test('lost fixture acknowledgement and lease release cannot restore or retry a launch',async t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  const leases=new MockHostedLeases(db,()=>1000);
  const lease=leases.acquire(who,intent,policy,approval);
  let calls=0;
  const provision=new MockHostedProvision(db,async()=>{
    calls++;leases.release(who,lease.id);
    throw Error('synthetic response lost');
  },()=>1000);
  assert.deepEqual(await provision.provision(who,lease.id,intent,policy,approval),{state:'review'});
  assert.deepEqual(await provision.provision(who,lease.id,intent,policy,approval),{state:'review'});
  assert.equal(calls,1);
});
