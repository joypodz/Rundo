import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {test} from 'vitest';
import {MockCredentialEnvelope} from '../helpers/server/legacy-preview/cloud-runner/mock-secret.ts';

const payload=()=>Buffer.from('rundo-fixture-'+randomBytes(16).toString('hex'));
const permit={id:randomUUID(),principal:{tenant:'test',actor:'owner'},workspaceId:'work',taskId:'task',
  actionDigest:'a'.repeat(64),issuedAt:1000,expiresAt:5000};

test('synthetic credential envelope fails closed on ciphertext, scope, and time changes',async()=>{
  let now=1000;
  const store=new MockCredentialEnvelope('fixture-key',randomBytes(32),()=>now);
  const raw=payload(),sealed=store.seal(permit,raw);
  assert.notEqual(store.seal(permit,raw).nonce,sealed.nonce);
  assert.doesNotMatch(JSON.stringify(sealed),new RegExp(raw.toString()));
  assert.throws(()=>store.seal(permit,Buffer.from('not a synthetic key')),/许可无效/);
  const untouched=()=>{assert.fail('must not release plaintext');};
  const badTag=(sealed.tag[0]==='a'?'b':'a')+sealed.tag.slice(1);
  await assert.rejects(store.use({...sealed,tag:badTag},permit,untouched),/许可无效/);
  await assert.rejects(store.use(sealed,{...permit,workspaceId:'other'},untouched),/许可无效/);
  await assert.rejects(store.use(sealed,{...permit,actionDigest:'b'.repeat(64)},untouched),/许可无效/);
  await assert.rejects(store.use(sealed,{...permit,principal:{...permit.principal,tenant:'elsewhere'}},untouched),/许可无效/);
  now=5000;await assert.rejects(store.use(sealed,permit,untouched),/许可无效/);
  now=999;await assert.rejects(store.use(sealed,permit,untouched),/许可无效/);
  now=1000;store.close();await assert.rejects(store.use(sealed,permit,untouched),/许可无效/);
});

test('synthetic credential use is single shot and releases only a short-lived buffer',async()=>{
  const store=new MockCredentialEnvelope('fixture-key',randomBytes(32),()=>2000);
  const raw=payload(),sealed=store.seal(permit,raw);
  let retained:Buffer|undefined;
  let finish!:()=>void;
  const gate=new Promise<void>(resolve=>{finish=resolve;});
  const run=store.use(sealed,permit,async bytes=>{
    retained=bytes;assert.deepEqual(bytes,raw);await gate;throw Error('synthetic callback failed');
  });
  try{await assert.rejects(store.use(sealed,permit,()=>assert.fail('duplicate')),/已消费/);}
  finally{finish();}
  await assert.rejects(run,/synthetic callback failed/);
  assert.ok(retained?.every(byte=>byte===0));
  store.close();raw.fill(0);
});
