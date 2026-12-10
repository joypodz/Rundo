export {sqliteFeishuReviewedTurns} from './feishu-reviewed-turn.ts';
import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '@rundo/protocol/ingress-contract';
import type {RuntimePostgres} from './postgres.ts';

type Prefix='runtime_'|'rundo_runtime_';
type Bound=Readonly<{registration:string;installation:string;chat:string;driverId:string;nativeCardBinding?:string}>;
type Review={id:string;taskId:string;text:string};
export type FeishuFollowupReviews=Readonly<{
  offer(who:Principal,target:string|{parentCard:string},thread:string,eventId:string,messageId:string,text:string):Promise<void>;
  pending(who:Principal):Promise<Review[]>;
  dismiss(who:Principal,taskId:string,reviewId:string):Promise<boolean>;
}>;

// Receipt keys outlive dismissal. Clearing the text does not allow a provider retry to reopen the review.
export function feishuReviewsMigration(p:Prefix){
  return `CREATE TABLE IF NOT EXISTS ${p}feishu_review_bindings(
      task_id TEXT PRIMARY KEY REFERENCES ${p}tasks(id) ON DELETE CASCADE, registration TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ${p}feishu_reviews(
      seq ${p==='runtime_'?'INTEGER PRIMARY KEY':'BIGSERIAL PRIMARY KEY'},id TEXT NOT NULL UNIQUE,
      task_id TEXT NOT NULL REFERENCES ${p}feishu_review_bindings(task_id) ON DELETE CASCADE,
      tenant TEXT NOT NULL,installation TEXT NOT NULL,event_id TEXT NOT NULL,message_id TEXT NOT NULL,body TEXT,slot INTEGER,
      CHECK((body IS NULL AND slot IS NULL) OR (body IS NOT NULL AND slot IS NOT NULL AND slot BETWEEN 1 AND 64)),
      UNIQUE(task_id,slot),
      UNIQUE(tenant,installation,event_id),UNIQUE(tenant,installation,message_id)
    );
    CREATE INDEX IF NOT EXISTS ${p}feishu_pending_reviews ON ${p}feishu_reviews(tenant,installation,seq DESC) WHERE body IS NOT NULL;`;
}
type Rows=Record<string,unknown>[];
type Capture=(who:Principal,reviewId:string,taskId:string,parentCard:string)=>void;
type Query=(sql:string,params:string[],onInsert?:(rows:Rows)=>void)=>Promise<Rows>;
function reviewStore(p:Prefix,run:Query,bound:Bound,capture?:Capture):FeishuFollowupReviews{
  const {registration,installation,driverId,chat}=bound;
  const join=`${p}tasks t JOIN ${p}feishu_review_bindings b ON b.task_id=t.id`;
  // The registration identity was pinned atomically on original intake. Merely reusing an
  // installation alias, chat id, local owner, or an old task UUID is not a binding.
  const scope=`t.tenant=? AND t.actor=? AND t.installation=? AND t.driver_id=? AND t.channel='feishu'
    AND b.registration=? AND substr(t.thread,1,length(?))=?`;
  const args=(who:Principal)=>[who.tenant,who.actor,installation,driverId,registration,chat+':',chat+':'];
  return {
    async offer(who,target,thread,eventId,messageId,text){
      if(!text.trim()||Buffer.byteLength(text)>3000||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))return;
      const card=typeof target!=='string';
      if(card&&(!bound.nativeCardBinding||!/^om_[a-zA-Z0-9_-]{2,96}$/.test(target.parentCard)))return;
      // A thread alone is not a task id. Verify the exact provider-confirmed parent card and
      // refuse multi-task threads (including tasks from older registrations or other drivers).
      // Resolve the target inside the write, never from a preflight list, a title, or recency.
      const exact=typeof target==='string'?'t.id=?':`EXISTS(SELECT 1 FROM ${p}feishu_live_cards c
        JOIN ${p}intake_receipts n ON n.task_id=c.id AND n.state='sent' WHERE c.id=t.id
          AND c.installation=t.installation AND c.thread=t.thread AND c.child=? AND c.binding=?)
        AND NOT EXISTS(SELECT 1 FROM ${p}tasks other WHERE other.id<>t.id AND other.tenant=t.tenant
          AND other.channel=t.channel AND other.installation=t.installation AND other.thread=t.thread)`;
      const targetArgs=typeof target==='string'?[target]:[target.parentCard,bound.nativeCardBinding!];
      // At most 64 open reviews per task. On a full queue or a concurrent slot collision the
      // constraint aborts the write (webhook 503); a retry of a committed receipt always wins first.
      await run(`WITH RECURSIVE slots(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM slots WHERE n<64)
        INSERT INTO ${p}feishu_reviews(id,task_id,tenant,installation,event_id,message_id,body,slot)
        SELECT ?,t.id,t.tenant,t.installation,?,?,?,(SELECT MIN(n) FROM slots WHERE NOT EXISTS(
          SELECT 1 FROM ${p}feishu_reviews live WHERE live.task_id=t.id AND live.slot=n))
        FROM ${join} WHERE ${scope} AND ${exact} AND t.thread=? AND NOT EXISTS(
          SELECT 1 FROM ${p}feishu_reviews old WHERE old.tenant=t.tenant AND old.installation=t.installation
            AND (old.event_id=? OR old.message_id=?)) RETURNING id,task_id`,[randomUUID(),eventId,messageId,text,...args(who),...targetArgs,thread,eventId,messageId],
        capture&&typeof target!=='string'?rows=>{for(const r of rows)capture(who,String(r.id),String(r.task_id),target.parentCard);}:undefined);
    },
    async pending(who){
      return (await run(`SELECT r.id,r.task_id AS "taskId",r.body AS text FROM ${join}
        JOIN ${p}feishu_reviews r ON r.task_id=t.id
        WHERE ${scope} AND r.body IS NOT NULL ORDER BY r.seq DESC LIMIT 50`,args(who))) as Review[];
    },
    async dismiss(who,taskId,reviewId){
      return (await run(`UPDATE ${p}feishu_reviews SET body=NULL,slot=NULL WHERE id=? AND task_id=? AND EXISTS(
        SELECT 1 FROM ${join} WHERE ${scope} AND t.id=?) RETURNING id`,[reviewId,taskId,...args(who),taskId])).length===1;
    },
  };
}
export const sqliteFeishuFollowupReviews=(db:DatabaseSync,bound:Bound,capture?:Capture)=>reviewStore('runtime_',
  async(sql,params,after)=>{
    if(!after)return db.prepare(sql).all(...params);
    // Only the successful initial native-card insert can capture a live run. Redelivery never backfills a pin.
    db.exec('BEGIN IMMEDIATE');try{const rows=db.prepare(sql).all(...params);after(rows);db.exec('COMMIT');return rows;}
    catch(e){db.exec('ROLLBACK');throw e;}
  },bound,capture);
export const pgFeishuFollowupReviews=(db:RuntimePostgres,bound:Bound)=>reviewStore('rundo_runtime_',
  async(sql,params)=>{let n=0;return (await db.query(sql.replace(/\?/g,()=>'$'+(++n)),params)).rows;},bound);
