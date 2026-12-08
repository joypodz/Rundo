import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {DurableMockDriver} from '../tests/helpers/agent-drivers/durable-mock.ts';

test('durable Mock recovers the original ID and orders completion and cancellation across restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-durable-mock-'));
  const file=join(dir,'provider.sqlite');
  let now=1,driver=new DurableMockDriver(file,()=>now);
  let closed=false;
  t.after(async()=>{if(!closed)driver.close();await rm(dir,{recursive:true,force:true});});
  const input={runId:'early',idempotencyKey:'early:start',prompt:'synthetic prompt not persisted verbatim'};
  const one=await driver.start(input);
  const two=await driver.start({...input,runId:'late',idempotencyKey:'late:start'});
  assert.deepEqual(await driver.start(input),one);
  await assert.rejects(driver.start({...input,prompt:'different'}),/不同内容/);
  assert.equal(await driver.lookup('missing'),undefined);
  now=250;await driver.requestCancel(one.externalId);
  now=990;await driver.requestCancel(one.externalId);await driver.requestCancel(two.externalId);
  driver.close();driver=new DurableMockDriver(file,()=>now);
  assert.deepEqual(await driver.lookup('early:start'),one);
  now=2000;
  assert.deepEqual(await driver.getStatus(one.externalId),{state:'cancelled'});
  assert.equal((await driver.getStatus(two.externalId)).state,'succeeded');
  await assert.rejects(driver.getStatus('old-path'),/未找到/);
  driver.close();closed=true;
  assert.doesNotMatch((await readFile(file)).toString('utf8'),/synthetic prompt not persisted verbatim/);
});


test('durable Mock marks its exact unmarked predecessor without touching other SQLite files',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-mock-marker-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const other=join(dir,'other.sqlite'),legacy=join(dir,'legacy.sqlite');
  let db=new DatabaseSync(other);
  db.exec('CREATE TABLE other(id TEXT PRIMARY KEY);');db.close();
  const before=await readFile(other);
  assert.throws(()=>new DurableMockDriver(other),/不是 Rundo 模拟执行账本/);
  assert.deepEqual(await readFile(other),before);
  db=new DatabaseSync(legacy);
  db.exec(`CREATE TABLE IF NOT EXISTS mock_executions(
    idempotency_key TEXT PRIMARY KEY,id TEXT NOT NULL UNIQUE,fingerprint TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('running','succeeded','cancelled')),
    finish_at INTEGER NOT NULL,cancel_at INTEGER
  ) WITHOUT ROWID;
  INSERT INTO mock_executions VALUES('old:start','old-id','fixture','succeeded',200,NULL);`);
  db.close();
  const mock=new DurableMockDriver(legacy);
  try{assert.deepEqual(await mock.lookup('old:start'),{externalId:'old-id'});}
  finally{mock.close();}
  db=new DatabaseSync(legacy);
  try{assert.equal(db.prepare('PRAGMA user_version').get()?.user_version,1);}
  finally{db.close();}
});
