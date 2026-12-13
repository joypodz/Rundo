import {createHash,randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '@rundo/protocol';
import {webContinuationTarget,followupPolicy} from '@rundo/core';
import type {SqliteRuntimeLedger} from './ledger.ts';

type Mode='steer'|'queue';
type Intent=Readonly<{requestId:string;mode:Mode;text:string}>;
type State='awaiting_run'|'pending'|'approved'|'rejected'|'expired'|'claimed'|'inserted'|'uncertain'|'limit_reached'|'not_sent';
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
    );
    CREATE INDEX IF NOT EXISTS runtime_followups_active ON runtime_followups(task_id,run_id)
      WHERE state IN ('pending','approved','claimed');
    CREATE INDEX IF NOT EXISTS runtime_followups_waiting ON runtime_followups(task_id)
      WHERE state='awaiting_run';
    CREATE INDEX IF NOT EXISTS runtime_followups_deferred ON runtime_followups(expires_at)
      WHERE state IN ('awaiting_run','pending','approved','claimed');
    CREATE TABLE IF NOT EXISTS runtime_chat_followups(
      followup_id TEXT PRIMARY KEY NOT NULL REFERENCES runtime_followups(id) ON DELETE CASCADE,
      launch_digest TEXT NOT NULL,after_seq INTEGER CHECK(after_seq BETWEEN 0 AND 128)
    ) WITHOUT ROWID;
    CREATE TRIGGER IF NOT EXISTS runtime_chat_waiting_stopped AFTER UPDATE OF state,cancel_pending ON runtime_tasks
      WHEN NEW.cancel_pending<>0 OR NEW.state IN ('cancel_requested','succeeded','cancelled','failed')
    BEGIN
      UPDATE runtime_followups SET state='not_sent' WHERE task_id=NEW.id AND state='awaiting_run';
    END;
    CREATE TRIGGER IF NOT EXISTS runtime_chat_waiting_finished AFTER INSERT ON runtime_final_receipts
    BEGIN
      UPDATE runtime_followups SET state='not_sent' WHERE task_id=NEW.task_id AND state='awaiting_run';
    END;
    CREATE TRIGGER IF NOT EXISTS runtime_followups_on_receipt AFTER INSERT ON runtime_final_receipts
    BEGIN
      UPDATE runtime_followups SET state='not_sent' WHERE task_id=NEW.task_id AND run_id=NEW.external_id
        AND state IN ('pending','approved');
    END;
    CREATE TRIGGER IF NOT EXISTS runtime_followups_on_end AFTER UPDATE OF state ON runtime_tasks
      WHEN NEW.state IN ('cancel_requested','succeeded','cancelled','failed')
    BEGIN
      UPDATE runtime_followups SET state='not_sent' WHERE task_id=NEW.id AND run_id=NEW.external_id
        AND state IN ('pending','approved');
      UPDATE runtime_followups SET state='uncertain' WHERE task_id=NEW.id AND run_id=NEW.external_id
        AND state='claimed' AND NEW.state<>'cancel_requested';
    END;`);
  }
  #tx<T>(work:()=>T){
    this.#db.exec('BEGIN IMMEDIATE');
    try{const value=work();this.#db.exec('COMMIT');return value;}
    catch(error){this.#db.exec('ROLLBACK');throw error;}
  }
  #sample(){
    const now=this.#clock();
    if(!Number.isSafeInteger(now)||now<0||now>Number.MAX_SAFE_INTEGER-followupPolicy.waitingMs)throw rejected();
    return now;
  }
  #now(observed=0){
    const now=Math.max(observed,this.#sample());
    return Number(this.#db.prepare('UPDATE runtime_followup_clock SET watermark=MAX(watermark,?) WHERE singleton=1 RETURNING watermark')
      .get(now)?.watermark);
  }
  #task(who:Principal,taskId:string,runId?:string){
    const task=this.#ledger.get(who,taskId);
    if(task?.state!=='running'||task.cancelPending!==0||!task.externalId||runId&&task.externalId!==runId)return;
    return this.#db.prepare('SELECT 1 FROM runtime_final_receipts WHERE task_id=? AND external_id=?')
      .get(taskId,task.externalId)?undefined:task;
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
  #chatPin(id:string){
    return this.#db.prepare('SELECT launch_digest FROM runtime_chat_followups WHERE followup_id=?').get(id)?.launch_digest;
  }
  #currentChat(who:Principal,item:Item){
    const pin=this.#chatPin(item.id);
    if(pin===undefined)return true;
    const task=this.#ledger.get(who,item.taskId),node=this.#ledger.sessionNode(who,item.taskId);
    if(!node||!task?.approval||item.mode!=='queue')return false;
    const scope={...who,id:item.taskId,approvalId:task.approval.id,workspace:node.workspace};
    const target=webContinuationTarget(scope,task,node);
    return target?.kind==='attached'&&target.runId===item.runId&&!this.#ledger.registrationUnavailable(who,item.taskId)&&
      pin===hashes([who.tenant,who.actor,item.taskId,scope.workspace,scope.approvalId,task.approval.actionDigest])&&
      item.digest===hashes([who.tenant,who.actor,item.taskId,item.runId,item.id,item.requestId,item.mode,item.text]);
  }
  /** A cold-start continuation is a receipt only. It has no usable run
   * grant and gets a different digest when the actual writer attaches. */
  offerChat(who:Principal,taskId:string,workspace:string,approvalId:string,intent:Omit<Intent,'mode'>){
    return this.#offer(who,taskId,{...intent,mode:'queue'},{workspace,approvalId});
  }
  offer(who:Principal,taskId:string,intent:Intent){
    return this.#offer(who,taskId,intent);
  }
  #offer(who:Principal,taskId:string,intent:Intent,chat?:{workspace:string;approvalId:string}){
    if(typeof intent.requestId!=='string'||!idGrammar.test(intent.requestId)||intent.requestId.startsWith('feishu-native:')||!['steer','queue'].includes(intent.mode)||typeof intent.text!=='string'||
      !intent.text.trim()||Buffer.byteLength(intent.text)>3000)throw rejected();
    return this.#tx(()=>{
      const task=chat?this.#ledger.get(who,taskId):this.#task(who,taskId);
      if(!task)return undefined;
      const target=chat&&webContinuationTarget({...who,...chat,id:taskId},task,this.#ledger.sessionNode(who,taskId));
      if(chat&&(!target||this.#ledger.registrationUnavailable(who,taskId)))return;
      const waiting=target?.kind==='waiting';
      const runId=waiting?'launch:'+target.approvalId:task.externalId;
      if(!runId)return;
      const now=target?.kind==='attached'?this.#now():undefined;
      if(now!==undefined)this.#bindWaiting(who,taskId,now);
      const old=this.#db.prepare('SELECT '+scopedFields+' FROM runtime_followups WHERE task_id=? AND request_id=?')
        .get(taskId,intent.requestId) as unknown as Item|undefined;
      if(old){
        if(old.mode!==intent.mode||old.text!==intent.text||old.runId!==runId||Boolean(chat)!==Boolean(this.#chatPin(old.id)))throw rejected();
        return {item:old,duplicate:true};
      }
      if(!waiting&&this.#exhausted(taskId,runId))return undefined;
      const count=Number(this.#db.prepare('SELECT COUNT(*) AS n FROM runtime_followups WHERE task_id=?').get(taskId)?.n);
      if(!Number.isSafeInteger(count)||count>=32)throw rejected();
      const id=randomUUID();
      const digest=hashes([who.tenant,who.actor,taskId,runId,id,intent.requestId,intent.mode,intent.text,
        ...(waiting?[chat!.workspace,task.approval!.actionDigest]:[])]);
      this.#db.prepare(`INSERT INTO runtime_followups(id,task_id,run_id,request_id,mode,text,digest,expires_at,state)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(id,taskId,runId,intent.requestId,intent.mode,intent.text,digest,
          (now??this.#now())+(waiting?followupPolicy.waitingMs:followupPolicy.approvalMs),waiting?'awaiting_run':'pending');
      if(chat)this.#db.prepare('INSERT INTO runtime_chat_followups(followup_id,launch_digest) VALUES(?,?)')
        .run(id,hashes([who.tenant,who.actor,taskId,chat.workspace,chat.approvalId,task.approval!.actionDigest]));
      return {item:this.#existing(taskId,id)!,duplicate:false};
    });
  }
  #bindWaiting(who:Principal,taskId:string,now:number){
    const waiting=this.#db.prepare("SELECT "+scopedFields+" FROM runtime_followups WHERE task_id=? AND state='awaiting_run'")
      .all(taskId) as unknown as Item[];
    if(!waiting.length)return;
    const task=this.#ledger.get(who,taskId),node=this.#ledger.sessionNode(who,taskId);
    if(!task?.approval||!node||task.state!=='running')return;
    const target=webContinuationTarget({...who,id:taskId,approvalId:task.approval.id,workspace:node.workspace},task,node);
    const attached=target?.kind==='attached'&&!this.#ledger.registrationUnavailable(who,taskId);
    for(const item of waiting){
      const fields=[item.id,item.requestId,item.mode,item.text];
      const match=attached&&item.mode==='queue'&&item.runId==='launch:'+task.approval.id&&
        item.digest===hashes([who.tenant,who.actor,taskId,item.runId,...fields,node.workspace,task.approval.actionDigest]);
      if(!match||now>=item.expiresAt||this.#exhausted(taskId,target.runId)){
        this.#db.prepare("UPDATE runtime_followups SET state=? WHERE id=?")
          .run(!match?'not_sent':now>=item.expiresAt?'expired':'limit_reached',item.id);
        continue;
      }
      const digest=hashes([who.tenant,who.actor,taskId,target.runId,...fields]);
      this.#db.prepare("UPDATE runtime_followups SET run_id=?,digest=?,expires_at=?,state='pending' WHERE id=?")
        .run(target.runId,digest,now+followupPolicy.approvalMs,item.id);
    }
  }
  unsent(who:Principal,taskId:string){
    return Number(this.#db.prepare(`SELECT COUNT(*) AS n FROM runtime_tasks t JOIN runtime_followups f
      ON f.task_id=t.id AND (f.run_id=t.external_id OR f.run_id LIKE 'launch:%') WHERE t.tenant=? AND t.actor=? AND t.id=? AND
      f.state IN ('not_sent','limit_reached') AND f.request_id<>('feishu-native:'||f.id)`)
      .get(who.tenant,who.actor,taskId)?.n??0);
  }
  pending(who:Principal,taskId:string){
    return this.pendingIds(who,[taskId]).has(taskId);
  }
  /** An inbox read should not open a write transaction for every live task.
   * Only advance the durable clock when a review actually exists. */
  pendingIds(who:Principal,ids:readonly string[]){
    if(ids.length>128)throw rejected();
    const result=new Set<string>();
    if(!ids.length)return result;
    const rows=this.#db.prepare(`SELECT t.id,MAX(f.expires_at) AS deadline FROM runtime_tasks t
      JOIN runtime_followups f ON f.task_id=t.id AND f.run_id=t.external_id
      WHERE t.tenant=? AND t.actor=? AND t.id IN (${ids.map(()=>'?').join(',')})
        AND t.state='running' AND t.cancel_pending=0 AND f.state='pending'
        AND NOT EXISTS(SELECT 1 FROM runtime_final_receipts r WHERE r.task_id=t.id AND r.external_id=t.external_id)
      GROUP BY t.id`).all(who.tenant,who.actor,...ids);
    if(rows.length){
      const now=this.#tx(()=>this.#now());
      for(const row of rows)if(Number(row.deadline)>now)result.add(String(row.id));
    }
    return result;
  }
  list(who:Principal,taskId:string){
    if(!this.#ledger.get(who,taskId))return undefined;
    return this.#tx(()=>{
      const now=this.#now();
      this.#db.prepare("UPDATE runtime_followups SET state='expired' WHERE task_id=? AND expires_at<=? AND state IN ('awaiting_run','pending','approved')")
        .run(taskId,now);
      this.#bindWaiting(who,taskId,now);
      return this.#db.prepare('SELECT '+scopedFields+' FROM runtime_followups WHERE task_id=? AND request_id <> (\'feishu-native:\' || id) ORDER BY sequence')
        .all(taskId) as unknown as Item[];
    });
  }
  /** Insertion order may differ from proposal order. The driver flushes
   * the previous turn before confirming the next prompt, synchronously
   * with this ledger. A missing boundary is never guessed from timing. */
  turns(who:Principal,taskId:string){
    return this.#db.prepare(`SELECT f.id,b.after_seq AS after FROM runtime_tasks t
      JOIN runtime_followups f ON f.task_id=t.id AND f.run_id=t.external_id
      LEFT JOIN runtime_chat_followups b ON b.followup_id=f.id
      WHERE t.tenant=? AND t.actor=? AND t.id=? AND t.channel='web'
        AND t.installation='runtime' AND t.thread='direct' AND f.state='inserted'
      ORDER BY b.after_seq,f.sequence`).all(who.tenant,who.actor,taskId) as unknown as {id:string;after:number|null}[];
  }
  decide(who:Principal,taskId:string,id:string,digest:string,allow:boolean){
    return this.#tx(()=>{
      const item=this.#existing(taskId,id);
      if(!item||!this.#task(who,taskId,item.runId))return undefined;
      const next=allow?'approved':'rejected';
      if(item.digest!==digest||this.#now()>=item.expiresAt||allow&&!this.#currentChat(who,item))throw rejected();
      if(item.state===next)return item;
      if(item.state!=='pending'||allow&&this.#exhausted(taskId,item.runId))throw rejected();
      this.#db.prepare("UPDATE runtime_followups SET state=? WHERE id=?").run(next,id);
      return this.#existing(taskId,id);
    });
  }
  claim(who:Principal,taskId:string,runId:string,native?:(now:number)=>{id:string;mode:Mode;text:string;reviewedNative:true}|undefined,atTurnEnd=true){
    // The foreground checks every 100 ms. A queued chat input or a proposal
    // on another run should not turn all readers into SQLite writers. Until
    // the first deadline is crossed, no expiry decision can change. Preserve
    // that crossing globally even if the clock rolls back before the next poll.
    let observed=0;
    if(!native){
      if(!this.#db.prepare(`SELECT 1 FROM runtime_followups
        WHERE state IN ('awaiting_run','pending','approved','claimed') LIMIT 1`).get())return;
      if(!atTurnEnd&&!this.#db.prepare("SELECT 1 FROM runtime_followups WHERE task_id=? AND state='awaiting_run' LIMIT 1").get(taskId)){
        const ready=this.#db.prepare(`SELECT id FROM runtime_followups WHERE task_id=? AND run_id=? AND state='approved'
          AND expires_at>(SELECT watermark FROM runtime_followup_clock WHERE singleton=1)
          ORDER BY CASE mode WHEN 'steer' THEN 0 ELSE 1 END,sequence LIMIT 1`).get(taskId,runId);
        if(!ready||!followupPolicy.canClaim(atTurnEnd,Boolean(this.#chatPin(String(ready.id))))){
          const next=this.#db.prepare(`SELECT expires_at FROM runtime_followups
            WHERE state IN ('awaiting_run','pending','approved','claimed')
              AND expires_at>(SELECT watermark FROM runtime_followup_clock WHERE singleton=1)
            ORDER BY expires_at LIMIT 1`).get();
          if(!next)return;
          observed=this.#sample();
          if(observed<Number(next.expires_at))return;
        }
      }
    }
    return this.#tx(()=>{
      if(!this.#task(who,taskId,runId))return undefined;
      const now=this.#now(observed);
      this.#bindWaiting(who,taskId,now);
      if(this.#exhausted(taskId,runId))return undefined;
      // A chat queue must not reserve the only foreground slot while the
      // previous answer is still streaming. Leave it unclaimed and expirable
      // until end_turn. Existing manual and native controls keep their policy.
      this.#db.prepare(`UPDATE runtime_followups SET state='expired'
        WHERE task_id=? AND run_id=? AND state IN ('pending','approved') AND expires_at<=?`).run(taskId,runId,now);
      // An ambiguous receipt fences later control intents rather than starting another write.
      if(this.#db.prepare("SELECT 1 FROM runtime_followups WHERE task_id=? AND run_id=? AND state IN ('claimed','uncertain') LIMIT 1")
        .get(taskId,runId))return undefined;
      const item=this.#db.prepare(`SELECT ${scopedFields} FROM runtime_followups
        WHERE task_id=? AND run_id=? AND state='approved' AND expires_at>?
        ORDER BY CASE mode WHEN 'steer' THEN 0 ELSE 1 END,sequence LIMIT 1`).get(taskId,runId,now) as unknown as Item|undefined;
      if(!item)return native?.(now);
      if(!followupPolicy.canClaim(atTurnEnd,Boolean(this.#chatPin(item.id))))return undefined;
      if(!this.#currentChat(who,item)){
        this.#db.prepare("UPDATE runtime_followups SET state='not_sent' WHERE id=?").run(item.id);
        return undefined;
      }
      this.#db.prepare("UPDATE runtime_followups SET state='claimed' WHERE id=?").run(item.id);
      return this.#existing(taskId,item.id);
    });
  }
  beforeSend(who:Principal,taskId:string,runId:string,id:string,spend?:(at:number)=>boolean):'valid'|'expired'{
    return this.#tx(()=>{
      const item=this.#existing(taskId,id);
      if(!this.#task(who,taskId,runId)||item?.runId!==runId||item.state!=='claimed'||this.#exhausted(taskId,runId)||!this.#currentChat(who,item))throw rejected();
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
      if(insertedId!==undefined&&task.channel==='web'&&task.installation==='runtime'&&task.thread==='direct')
        this.#db.prepare(`UPDATE runtime_chat_followups SET after_seq=(SELECT COALESCE(MAX(seq),0)
          FROM runtime_output WHERE task_id=? AND external_id=?) WHERE followup_id=?`).run(taskId,runId,id);
      if(insertedId!==undefined&&this.#exhausted(taskId,runId)){
        // The provider acknowledged the last slot. Only unclaimed offers are known unsent.
        this.#db.prepare(`UPDATE runtime_followups SET state=CASE WHEN expires_at<=? THEN 'expired' ELSE 'limit_reached' END
          WHERE task_id=? AND run_id=? AND state IN ('pending','approved')`).run(this.#now(),taskId,runId);
      }
      return true;
    });
  }
}
