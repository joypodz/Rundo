import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {AgentManifest} from '../../packages/protocol/src/agent/manifest.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';

it('validates A2A metadata without accepting unscoped or embedded credentials',()=>{
  const manifest={name:'external',displayName:'External',version:'1.0.0',driver:'a2a',runtime:'cloud',
    entry:'https://service.invalid/a2a',capabilities:{tags:[],supportsSteer:false,costTier:'medium'}};
  expect(AgentManifest.parse(manifest)).toMatchObject({driver:'a2a',runtime:'cloud'});
  for(const entry of ['http://service.invalid/a2a','https://user:secret@service.invalid/a2a','https://service.invalid/a2a?token=fixture'])
    expect(AgentManifest.safeParse({...manifest,entry}).success).toBe(false);
  expect(AgentManifest.safeParse({...manifest,runtime:'local'}).success).toBe(false);
});

it('prepares the SQLite memory table without automatically composing past memories into tasks',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    new SqliteRuntimeLedger(db);
    const id=randomUUID(),insert=db.prepare('INSERT INTO runtime_memories VALUES (?,?,?,?,?,?)');
    insert.run('fixture','owner','workspace',id,'private synthetic rule',1000);
    expect(()=>insert.run('fixture','owner','workspace',id,'duplicate',1000)).toThrow();
    expect(()=>insert.run('fixture','owner','',randomUUID(),'invalid scope',1000)).toThrow();
    insert.run('fixture','other','workspace',id,'other synthetic rule',1000);
    const reopened=new SqliteRuntimeLedger(db);
    const {task}=reopened.receive({tenant:'fixture',actor:'owner'},{channel:'web',installation:'runtime',thread:'direct',
      messageId:'one',text:'new task'},'local-acp');
    expect(task.text).toBe('new task');
    expect(db.prepare('SELECT body FROM runtime_memories WHERE tenant=? AND actor=? AND workspace=?')
      .all('fixture','owner','workspace')).toEqual([{body:'private synthetic rule'}]);
  }finally{db.close();}
});
