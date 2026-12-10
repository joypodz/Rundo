import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {privateSlackRegistration,privateSlackRuleDriver,privateSlackSource,sqlitePrivateSlackRuleMigration} from '../../packages/db/src/runtime/private-slack-rules.ts';
const who={tenant:'local-owner',actor:'owner'};
const slot={...who,workspace:'work',configurationRevision:'a'.repeat(64),team:'TEAM',app:'APP',channel:'ROOM',bot:'BOT',user:'USER'};
const raw={installation:'slack-live-TEAM-APP',thread:'ROOM:1770000000.000000',messageId:'MSG1',rawText:'<@BOT> /review-rules   Hello',instruction:'Hello'};

it('binds the exact signed text and registered identities but never persists a rotating service credential',()=>{
  const orig=privateSlackSource(slot,who,raw),rotated={...slot,signingSecret:'synthetic-rotation'};
  expect(orig).toEqual(privateSlackSource(rotated,who,{...raw}));expect(Object.keys(orig).sort()).toEqual(['inputDigest','registration']);
  expect(privateSlackSource(slot,who,{...raw,rawText:raw.rawText+' '}).inputDigest).not.toBe(orig.inputDigest);
  for(const changed of [{actor:'new'},{tenant:'other'},{user:'NEXT'},{team:'NEXT'},{app:'NEXT'},{channel:'NEXT'},{bot:'NEXT'},
    {workspace:'next'},{configurationRevision:'b'.repeat(64)}])expect(privateSlackRegistration({...slot,...changed})).not.toBe(orig.registration);
  for(const bad of [{instruction:'other'},{rawText:'<@OTHER> /review-rules Hello'},{thread:'OTHER:1770000000.000000'},{installation:'other'}])
    expect(()=>privateSlackSource(slot,who,{...raw,...bad})).toThrow();
  expect(()=>privateSlackSource(slot,{...who,actor:'other'},raw)).toThrow();
  expect(()=>privateSlackRegistration({...slot,workspace:'default'})).toThrow();
});

it('denies old unscoped approval and claim updates on the reserved lane, including a missing source row, while leaving ordinary jobs alone',()=>{
  const db=new DatabaseSync(':memory:');
  try{
    db.exec(`CREATE TABLE runtime_tasks(id TEXT PRIMARY KEY,driver_id TEXT,state TEXT);
      CREATE TABLE runtime_approvals(task_id TEXT PRIMARY KEY,state TEXT);${sqlitePrivateSlackRuleMigration}`);
    for(const [id,driver] of [['plain','local-acp'],['private',privateSlackRuleDriver],['missing',privateSlackRuleDriver]]){
      db.prepare("INSERT INTO runtime_tasks VALUES(?,?,'queued')").run(id!,driver!);
      db.prepare("INSERT INTO runtime_approvals VALUES(?,'pending')").run(id!);
    }
    db.prepare('INSERT INTO runtime_private_slack_rules(task_id,raw_text,registration,input_digest) VALUES(?,?,?,?)').run('private','hello','a'.repeat(64),'b'.repeat(64));
    for(const id of ['missing','private']){
      for(const state of ['approved','rejected'])expect(()=>db.prepare('UPDATE runtime_approvals SET state=? WHERE task_id=?').run(state,id)).toThrow();
      expect(db.prepare("UPDATE runtime_tasks SET state='submitting' WHERE id=?").run(id).changes).toBe(0);
    }
    expect(db.prepare("UPDATE runtime_approvals SET state='approved' WHERE task_id='plain'").run().changes).toBe(1);
    expect(db.prepare("UPDATE runtime_tasks SET state='submitting' WHERE id='plain'").run().changes).toBe(1);
  }finally{db.close();}
});

it('pins an empty snapshot too; generic starts, source rebinding and failed transactions never spend or lend the private approval',async()=>{
  const {SqliteRuntimeLedger}=await import('../../packages/db/src/runtime/ledger.ts');
  const db=new DatabaseSync(':memory:'),actual={workspace:slot.workspace,configurationRevision:slot.configurationRevision};let online=true;
  try{
    const ledger=new SqliteRuntimeLedger(db,Date.now,undefined,{...who,...actual},{slot,current:()=>online});
    const plain=new SqliteRuntimeLedger(db),privateStore=ledger.openPrivateSlackRules()!,id=privateStore.receive(who,raw);
    expect(plain.openPrivateSlackRules()).toBeUndefined();
    const view=privateStore.review(who,id)!;expect(view.prompt).toBe(raw.instruction);
    const d={decision:'approve' as const,approvalId:view.approvalId,actionDigest:view.actionDigest};
    expect(privateStore.review({...who,actor:'different'},id)).toBeUndefined();
    expect(()=>plain.decideApproval(who,id,d)).toThrow();
    db.exec("CREATE TRIGGER fail_private AFTER UPDATE OF state ON runtime_approvals BEGIN SELECT RAISE(ABORT,'storage interrupted');END;");
    expect(()=>privateStore.decide(who,id,d)).toThrow();db.exec('DROP TRIGGER fail_private;');
    const permits=()=>db.prepare('SELECT start_permit,decision_permit FROM runtime_private_slack_rules WHERE task_id=?').get(id);
    expect(permits()).toEqual({start_permit:0,decision_permit:0});
    expect(privateStore.decide(who,id,d)?.approval?.state).toBe('approved');
    expect(plain.begin(who,id)).toBe(false);expect(ledger.beginForEnrollment(who,id,actual)).toBe(false);
    const other=new SqliteRuntimeLedger(db,Date.now,undefined,{...who,...actual},{slot:{...slot,bot:'OTHER'},current:()=>true});
    const unbound=other.openPrivateSlackRules()!;expect(unbound.review(who,id)).toBeUndefined();
    expect(unbound.begin(who,id,actual)).toBe(false);
    db.exec("CREATE TRIGGER fail_private AFTER UPDATE OF state ON runtime_tasks BEGIN SELECT RAISE(ABORT,'storage interrupted');END;");
    expect(()=>privateStore.begin(who,id,actual)).toThrow();db.exec('DROP TRIGGER fail_private;');
    expect(permits()).toEqual({start_permit:0,decision_permit:0});expect(privateStore.begin(who,id,actual)).toBe(true);
    expect(ledger.consumeRulePrompt(who,id,d.approvalId,d.actionDigest,actual)).toBe(false);
    const spend=()=>privateStore.consume(who,id,d.approvalId,d.actionDigest,actual);
    online=false;expect(spend()).toBe(false);online=true;
    expect(spend()).toBe(true);expect(spend()).toBe(false);
    expect(permits()).toEqual({start_permit:0,decision_permit:0});
  }finally{db.close();}
});
