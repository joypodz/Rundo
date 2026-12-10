import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '@rundo/protocol';
import type {SqliteRuntimeLedger} from './ledger.ts';

type Mode='steer'|'queue';
type Intent=Readonly<{requestId:string;mode:Mode;text:string}>;
type State='pending'|'approved'|'rejected'|'expired'|'claimed'|'inserted'|'uncertain'|'limit_reached';
type Item=Readonly<{id:string;taskId:string;runId:string;requestId:string;mode:Mode;text:string;
  digest:string;expiresAt:number;state:State;insertedId:string|null}>;
const idGrammar=/^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,127}$/;
const scopedFields='id,task_id AS taskId,run_id AS runId,request_id AS requestId,mode,text,digest,expires_at AS expiresAt,state,inserted_id AS insertedId';
const rejected=()=>Error('后续消息未获得可归属的确认');
const hashes=(values:readonly string[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');

/** Follow-ups are authorized for one attached run, never transferred to its replacement. */
export class SqliteRuntimeFollowups{
  readonly #db:DatabaseSync;
  readonly #ledger:SqliteRuntimeLedger;
  readonly #clock:()=>number;
  constructor(db:DatabaseSync,ledger:SqliteRuntimeLedger,clock=Date.now){
    this.#db=db;this.#ledger=ledger;this.#clock=clock;
    db.exec(`CREATE TABLE IF NOT EXISTS runtime_followup_clock(
      singleton INTEGER PRIMARY KEY CHECK(singleton=1),watermark INTEGER NOT NULL
    );
    INSERT OR IGNORE INTO runtime_followup_clock VALUES(1,0);
    CREATE TABLE IF NOT EXISTS runtime_followup_limits(
      task_id TEXT PRIMARY KEY NOT NULL,run_id TEXT NOT NULL,maximum INTEGER NOT NULL CHECK(maximum BETWEEN 0 AND 8)
    );
    CREATE TABLE IF NOT EXISTS runtime_followups(
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,
      task_id TEXT NOT NULL,run_id TEXT NOT NULL,request_id TEXT NOT NULL,
      mode TEXT NOT NULL,text TEXT NOT NULL,digest TEXT NOT NULL,
      expires_at INTEGER NOT NULL,state TEXT NOT NULL,inserted_id TEXT,
      UNIQUE(task_id,request_id)
    );`);
  }
  #tx<T>(work:()=>T){
    this.#db.exec('BEGIN IMMEDIATE');
    try{const value=work();this.#db.exec('COMMIT');return value;}
    catch(error){this.#db.exec('ROLLBACK');throw error;}
  }
  #now(){
    const now=this.#clock();
    if(!Number.isSafeInteger(now)||now<0||now>Number.MAX_SAFE_INTEGER-60_000)throw rejected();
    return Number(this.#db.prepare('UPDATE runtime_followup_clock SET watermark=MAX(watermark,?) WHERE singleton=1 RETURNING watermark')
      .get(now)?.watermark);
  }
  #task(who:Principal,taskId:string,runId?:string){
    const task=this.#ledger.get(who,taskId);
    return task?.state==='running'&&task.cancelPending===0&&task.externalId&&(!runId||task.externalId===runId)?task:undefined;
  }
  #existing(taskId:string,id:string){
    return this.#db.prepare('SELECT '+scopedFields+' FROM runtime_followups WHERE task_id=? AND id=?').get(taskId,id) as unknown as Item|undefined;
  }
  // The trusted worker pins a ceiling for this exact launch before its first prompt.
  // A restarted listener cannot raise it and a replacement handle never inherits it.
  pinLimit(who:Principal,taskId:string,runId:string,maximum:number){
    if(!Number.isSafeInteger(maximum)||maximum<0||maximum>8||!idGrammar.test(runId))throw rejected();
    this.#tx(()=>{
      const task=this.#ledger.get(who,taskId);
      if(task?.state!=='submitting'||task.approval?.state!=='approved'||task.cancelPending!==0||task.externalId)throw rejected();
      this.#db.prepare('INSERT OR IGNORE INTO runtime_followup_limits(task_id,run_id,maximum) VALUES(?,?,?)').run(taskId,runId,maximum);
      if(this.#limit(taskId,runId)?.maximum!==maximum)throw rejected();
    });
  }
  #limit(taskId:string,runId:string){
    const row=this.#db.prepare(`SELECT maximum,
      (SELECT COUNT(*) FROM runtime_followups f WHERE f.task_id=i.task_id AND f.run_id=i.run_id AND state='inserted') AS confirmed,
      EXISTS(SELECT 1 FROM runtime_followups f WHERE f.task_id=i.task_id AND f.run_id=i.run_id AND state IN ('claimed','uncertain')) AS uncertain
      FROM runtime_followup_limits i WHERE task_id=? AND run_id=?`).get(taskId,runId);
    return row?{maximum:Number(row.maximum),confirmed:Number(row.confirmed),uncertain:row.uncertain===1}:undefined;
  }
  limit(who:Principal,taskId:string){
    const task=this.#ledger.get(who,taskId);
    return task?.externalId?this.#limit(taskId,task.externalId):undefined;
  }
  #exhausted(taskId:string,runId:string){
    const limit=this.#limit(taskId,runId);
    return !!limit&&limit.confirmed>=limit.maximum;
  }
  offer(who:Principal,taskId:string,intent:Intent){
    if(typeof intent.requestId!=='string'||!idGrammar.test(intent.requestId)||intent.requestId.startsWith('feishu-native:')||!['steer','queue'].includes(intent.mode)||typeof intent.text!=='string'||
      !intent.text.trim()||Buffer.byteLength(intent.text)>3000)throw rejected();
    return this.#tx(()=>{
      const task=this.#task(who,taskId);
      if(!task)return undefined;
      const old=this.#db.prepare('SELECT '+scopedFields+' FROM runtime_followups WHERE task_id=? AND request_id=?')
        .get(taskId,intent.requestId) as unknown as Item|undefined;
      if(old){
        if(old.mode!==intent.mode||old.text!==intent.text||old.runId!==task.externalId)throw rejected();
        return {item:old,duplicate:true};
      }
      if(this.#exhausted(taskId,task.externalId!))return undefined;
      const count=Number(this.#db.prepare('SELECT COUNT(*) AS n FROM runtime_followups WHERE task_id=?').get(taskId)?.n);
      if(!Number.isSafeInteger(count)||count>=32)throw rejected();
      const id=randomUUID(),runId=task.externalId!;
      const digest=hashes([who.tenant,who.actor,taskId,runId,id,intent.requestId,intent.mode,intent.text]);
      this.#db.prepare(`INSERT INTO runtime_followups(id,task_id,run_id,request_id,mode,text,digest,expires_at,state)
        VALUES(?,?,?,?,?,?,?,?,'pending')`).run(id,taskId,runId,intent.requestId,intent.mode,intent.text,digest,this.#now()+30_000);
      return {item:this.#existing(taskId,id)!,duplicate:false};
    });
  }
  pending(who:Principal,taskId:string){
    if(!this.#task(who,taskId))return false;
    return this.#tx(()=>this.#db.prepare("SELECT 1 FROM runtime_followups WHERE task_id=? AND state='pending' AND expires_at>? LIMIT 1")
      .get(taskId,this.#now())!==undefined);
  }
  list(who:Principal,taskId:string){
    if(!this.#ledger.get(who,taskId))return undefined;
    return this.#tx(()=>{
      const now=this.#now();
      this.#db.prepare("UPDATE runtime_followups SET state='expired' WHERE task_id=? AND expires_at<=? AND state IN ('pending','approved')")
        .run(taskId,now);
      return this.#db.prepare('SELECT '+scopedFields+' FROM runtime_followups WHERE task_id=? AND request_id <> (\'feishu-native:\' || id) ORDER BY sequence')
        .all(taskId) as unknown as Item[];
    });
  }
  decide(who:Principal,taskId:string,id:string,digest:string,allow:boolean){
    return this.#tx(()=>{
      const item=this.#existing(taskId,id);
      if(!item||!this.#task(who,taskId,item.runId))return undefined;
      const next=allow?'approved':'rejected';
      if(item.digest!==digest||this.#now()>=item.expiresAt)throw rejected();
      if(item.state===next)return item;
      if(item.state!=='pending'||allow&&this.#exhausted(taskId,item.runId))throw rejected();
      this.#db.prepare("UPDATE runtime_followups SET state=? WHERE id=?").run(next,id);
      return this.#existing(taskId,id);
    });
  }
  claim(who:Principal,taskId:string,runId:string,native?:(now:number)=>{id:string;mode:Mode;text:string;reviewedNative:true}|undefined){
    return this.#tx(()=>{
      if(!this.#task(who,taskId,runId)||this.#exhausted(taskId,runId))return undefined;
      const now=this.#now();
      // An ambiguous receipt fences later control intents rather than starting another write.
      if(this.#db.prepare("SELECT 1 FROM runtime_followups WHERE task_id=? AND run_id=? AND state IN ('claimed','uncertain') LIMIT 1")
        .get(taskId,runId))return undefined;
      const item=this.#db.prepare(`SELECT ${scopedFields} FROM runtime_followups
        WHERE task_id=? AND run_id=? AND state='approved' AND expires_at>?
        ORDER BY CASE mode WHEN 'steer' THEN 0 ELSE 1 END,sequence LIMIT 1`).get(taskId,runId,now) as unknown as Item|undefined;
      if(!item)return native?.(now);
      this.#db.prepare("UPDATE runtime_followups SET state='claimed' WHERE id=?").run(item.id);
      return this.#existing(taskId,item.id);
    });
  }
  beforeSend(who:Principal,taskId:string,runId:string,id:string,spend?:(at:number)=>boolean):'valid'|'expired'{
    return this.#tx(()=>{
      const item=this.#existing(taskId,id);
      if(!this.#task(who,taskId,runId)||item?.runId!==runId||item.state!=='claimed'||this.#exhausted(taskId,runId))throw rejected();
      const now=this.#now();
      if(now<item.expiresAt&&(item.requestId!=='feishu-native:'+item.id||spend?.(now)===true))return 'valid';
      // This check runs strictly before the relevant wire write, never after a missing receipt.
      this.#db.prepare("UPDATE runtime_followups SET state='expired' WHERE id=? AND state='claimed'").run(id);
      return 'expired';
    });
  }
  settle(who:Principal,taskId:string,runId:string,id:string,insertedId?:string){
    if(insertedId!==undefined&&!idGrammar.test(insertedId))throw rejected();
    return this.#tx(()=>{
      const row=this.#existing(taskId,id),task=this.#ledger.get(who,taskId);
      if(!task||task.externalId!==runId||row?.runId!==runId)return false;
      const next=insertedId===undefined?'uncertain':'inserted';
      if(row.state===next&&row.insertedId===(insertedId??null))return true;
      if(row.state!=='claimed')return false;
      this.#db.prepare('UPDATE runtime_followups SET state=?,inserted_id=? WHERE id=?').run(next,insertedId??null,id);
      if(insertedId!==undefined&&this.#exhausted(taskId,runId)){
        // The provider acknowledged the last slot. Only unclaimed offers are known unsent.
        this.#db.prepare(`UPDATE runtime_followups SET state=CASE WHEN expires_at<=? THEN 'expired' ELSE 'limit_reached' END
          WHERE task_id=? AND run_id=? AND state IN ('pending','approved')`).run(this.#now(),taskId,runId);
      }
      return true;
    });
  }
}
