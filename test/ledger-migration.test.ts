import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {Ledger} from '../packages/db/src/index.ts';

test('unsupported version and unrelated SQLite file are refused without marking them',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-ledger-version-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const unrelated=join(dir,'unrelated.sqlite');
  let raw=new DatabaseSync(unrelated);
  raw.exec("CREATE TABLE notes(body TEXT); INSERT INTO notes VALUES ('kept');");
  raw.close();
  assert.throws(()=>new Ledger(unrelated),/其他应用/);
  raw=new DatabaseSync(unrelated);
  assert.equal(raw.prepare('PRAGMA journal_mode').get()?.journal_mode,'delete');
  assert.equal(raw.prepare('PRAGMA user_version').get()?.user_version,0);
  assert.equal(raw.prepare('SELECT body FROM notes').get()?.body,'kept');
  raw.close();

  const future=join(dir,'future.sqlite');
  const ledger=new Ledger(future);ledger.close();
  raw=new DatabaseSync(future);
  assert.equal(raw.prepare('PRAGMA application_id').get()?.application_id,0x52554e44);
  raw.exec('PRAGMA user_version=2');
  raw.close();
  assert.throws(()=>new Ledger(future),/不是受支持/);
  raw=new DatabaseSync(future);
  assert.equal(raw.prepare('PRAGMA user_version').get()?.user_version,2);
  raw.close();
});

test('an unmarked legacy ledger migrates and is not re-backfilled on later opens',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-ledger-upgrade-')),path=join(dir,'db.sqlite');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const who={tenant:'t',actor:'owner'};
  let db=new Ledger(path);
  const {task}=db.receive(who,{channel:'cli',installation:'test',thread:'a',messageId:'a',text:'keep me'},'mock');
  db.close();
  const raw=new DatabaseSync(path);
  raw.exec('PRAGMA application_id=0; PRAGMA user_version=0;');
  raw.close();
  db=new Ledger(path);
  assert.equal(db.get(who,task.id)?.text,'keep me');
  assert.equal(db.trace(who,task.id,0).length,1);
  db.close();
  db=new Ledger(path);
  assert.equal(db.trace(who,task.id,0).length,1);
  db.close();
});
