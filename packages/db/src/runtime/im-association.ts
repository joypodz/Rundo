import {createHash,createHmac,randomBytes} from 'node:crypto';
import {chooseImAssociation,imAssociationLabel} from '@rundo/core';
import type {Inbound,Principal} from '@rundo/protocol';
import type {RuntimePostgres} from './postgres.ts';

type Tx=Pick<RuntimePostgres,'query'>;
type Channel='slack'|'feishu';
type Source=Readonly<{installation:string;room:string;revision:string}>;
export type ImReviewRegistration=Readonly<{owner:Principal;workspace:string;driverId:string;slack:Source;feishu:Source}>;
type FreshRoot=Pick<Inbound,'channel'|'installation'|'thread'|'messageId'|'text'>;
type Receipt=Readonly<{duplicate:boolean;task:Readonly<{id:string}>}>;
const bad=()=>Error('跨渠道候选登记无效');
const hash=(values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
const ttl=600_000,capacity=64;
const dbMillis="floor(extract(epoch from clock_timestamp())*1000)::bigint";
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const safeName=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const revision=/^[a-f0-9]{64}$/;
const generationOk=(n:number)=>Number.isSafeInteger(n)&&n>=0&&n<2_147_483_647;
export const pgImReviewMigration=`
  CREATE TABLE IF NOT EXISTS rundo_runtime_im_review_scopes(
    scope text PRIMARY KEY, binding text, generation integer NOT NULL CHECK(generation>0),
    salt text NOT NULL, watermark bigint NOT NULL, blocked_until bigint NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS rundo_runtime_im_review_candidates(
    task_id text PRIMARY KEY REFERENCES rundo_runtime_tasks(id) ON DELETE CASCADE,
    scope text NOT NULL REFERENCES rundo_runtime_im_review_scopes(scope) ON DELETE CASCADE,
    generation integer NOT NULL, expires_at bigint NOT NULL,work text NOT NULL,intent text NOT NULL,
    tags text[] NOT NULL CHECK(cardinality(tags) BETWEEN 3 AND 12));
  CREATE INDEX IF NOT EXISTS rundo_runtime_im_review_window ON rundo_runtime_im_review_candidates(scope,generation,expires_at);`;

/** Private operator setup. Every registration revision must cover the verified provider identities,
 * permitted sender, address and channel configuration. Never derive those values from a webhook body.
 * A known generation can be attached by multiple instances; rotation is an explicit CAS, not startup discovery. */
export function pgImAssociationReview(db:RuntimePostgres,registration:ImReviewRegistration){
  const {tenant,actor}=registration.owner,{workspace,driverId}=registration;
  const sources={slack:{...registration.slack},feishu:{...registration.feishu}};
  if(![tenant,actor,driverId,workspace].every(v=>typeof v==='string'&&safeName.test(v))||
    workspace==='default'||workspace.length>64||Object.values(sources).some(s=>
      typeof s.installation!=='string'||!safeName.test(s.installation)||typeof s.room!=='string'||!safeName.test(s.room)||
      typeof s.revision!=='string'||!revision.test(s.revision)))throw bad();
  const scope=hash(['rundo/im-review/scope/v1',tenant,actor,workspace,driverId]);
  const binding=hash(['rundo/im-review/binding/v1',...(['slack','feishu'] as const).flatMap(ch=>{
    const s=sources[ch];return [ch,s.installation,s.room,s.revision];
  })]);
  const own=(who:Principal)=>who?.tenant===tenant&&who.actor===actor;
  async function rotate(expected:number,disable:boolean){
    if(!generationOk(expected)||(disable&&!expected))throw bad();
    return db.transaction(async tx=>{
      const args=[scope,disable?null:binding,randomBytes(32).toString('hex')];
      const result=expected===0?await tx.query<{generation:number}>(`
        INSERT INTO rundo_runtime_im_review_scopes(scope,binding,generation,salt,watermark)
        VALUES($1,$2,1,$3,${dbMillis}) ON CONFLICT(scope) DO NOTHING RETURNING generation`,args):
        await tx.query<{generation:number}>(`UPDATE rundo_runtime_im_review_scopes SET
          generation=generation+1,binding=$2,salt=$3,watermark=GREATEST(watermark,${dbMillis}),blocked_until=0
          WHERE scope=$1 AND generation=$4 ${disable?'AND binding=$5':''} RETURNING generation`,
          [...args,expected,...(disable?[binding]:[])]);
      const next=result.rows[0]?.generation;if(next===undefined)return null;
      // Even a later A → B → A configuration must not revive entries from the old generation of A.
      await tx.query('DELETE FROM rundo_runtime_im_review_candidates WHERE scope=$1',[scope]);
      return next;
    });
  }
  function attach(generation:number){
    if(!generationOk(generation)||!generation)throw bad();
    const slot=[scope,generation,binding];
    async function lock(tx:Tx){
      // All instances serialize admission/expiry/overflow for this scope. The database clock, not an
      // application node's clock, determines retention; the durable watermark never moves backwards.
      const {rows}=await tx.query<{salt:string;watermark:string;blocked_until:string}>(`
        UPDATE rundo_runtime_im_review_scopes SET watermark=GREATEST(watermark,${dbMillis})
        WHERE scope=$1 AND generation=$2 AND binding=$3 RETURNING salt,watermark,blocked_until`,slot);
      const row=rows[0];if(!row)return;
      const now=Number(row.watermark);
      await tx.query('DELETE FROM rundo_runtime_im_review_candidates WHERE scope=$1 AND expires_at<=$2',[scope,now]);
      return {now,blocked:Number(row.blocked_until)>now,salt:Buffer.from(row.salt,'hex')};
    }
    // Only the signature-verified root ingress invokes this inside the *creating* receive transaction.
    // The API does not authenticate provider signatures. Both the immutable creation timeline row
    // and the task must belong to this transaction; a post-commit replay cannot enroll history.
    async function recordFreshSignedRoot(tx:Tx,who:Principal,event:FreshRoot,receipt:Receipt){
      const ch=event.channel,id=receipt.task.id,text=event.text,installation=event.installation,thread=event.thread,messageId=event.messageId;
      if(!own(who)||receipt.duplicate!==false||!uuid.test(id)||(ch!=='slack'&&ch!=='feishu')||installation!==sources[ch].installation||
        !thread.startsWith(sources[ch].room+':')||thread.length<=sources[ch].room.length+1)return;
      const label=imAssociationLabel(text);if(!label)return;
      const match=await tx.query(`SELECT 1 FROM rundo_runtime_tasks t
        JOIN rundo_runtime_approvals a ON a.task_id=t.id AND a.state='pending'
        JOIN rundo_runtime_task_workspaces w ON w.task_id=t.id AND w.workspace=$8
        JOIN rundo_runtime_timeline e ON e.task_id=t.id AND e.kind='task' AND e.state='queued'
        WHERE t.id=$1 AND t.tenant=$2 AND t.actor=$3 AND t.driver_id=$4 AND t.channel=$5 AND t.installation=$6
          AND t.thread=$7 AND t.message_id=$9 AND t.state='queued' AND NOT t.cancel_pending AND t.text=$10
          AND t.xmin=pg_current_xact_id()::xid AND e.xmin=pg_current_xact_id()::xid`,
        [id,tenant,actor,driverId,ch,installation,thread,workspace,messageId,text]);
      if(!match.rows.length)return;
      // An explicitly participating stale intake must not commit a root outside the active window.
      const state=await lock(tx);if(!state)throw Error('跨 IM 候选登记已失效');
      if((await tx.query('SELECT 1 FROM rundo_runtime_im_review_candidates WHERE task_id=$1',[id])).rows.length)return;
      const rows=await tx.query('SELECT 1 FROM rundo_runtime_im_review_candidates WHERE scope=$1 LIMIT 64',[scope]);
      if(state.blocked||rows.rows.length>=capacity){
        // Never select a winner by evicting a competitor. Each omitted arrival extends the gap:
        // resume only after *all* roots omitted during overflow have aged out.
        await tx.query('UPDATE rundo_runtime_im_review_scopes SET blocked_until=$2 WHERE scope=$1',[scope,state.now+ttl]);
        await tx.query('DELETE FROM rundo_runtime_im_review_candidates WHERE scope=$1',[scope]);return;
      }
      const seal=(type:string,value:string)=>createHmac('sha256',state.salt).update(JSON.stringify([type,value])).digest('hex');
      await tx.query(`INSERT INTO rundo_runtime_im_review_candidates(task_id,scope,generation,expires_at,work,intent,tags)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,scope,generation,state.now+ttl,seal('work',label.work),seal('intent',label.intent),label.tags.map(t=>seal('tag',t))]);
    }
    async function preview(who:Principal,id:string){
      if(!own(who)||!uuid.test(id))return null;
      return db.transaction(async tx=>{
        const state=await lock(tx);if(!state||state.blocked)return null;
        const rows=await tx.query<{id:string;channel:Channel;work:string;intent:string;tags:string[]}>(`
          SELECT c.task_id AS id,t.channel,c.work,c.intent,c.tags FROM rundo_runtime_im_review_candidates c
          JOIN rundo_runtime_tasks t ON t.id=c.task_id JOIN rundo_runtime_approvals a ON a.task_id=t.id
          JOIN rundo_runtime_task_workspaces w ON w.task_id=t.id AND w.workspace=$5
          WHERE c.scope=$1 AND c.generation=$2 AND t.tenant=$3 AND t.actor=$4 AND t.driver_id=$6 AND NOT t.cancel_pending
            AND ((t.channel='slack' AND t.installation=$7 AND starts_with(t.thread,$8)) OR
                 (t.channel='feishu' AND t.installation=$9 AND starts_with(t.thread,$10)))
            AND ((t.state='queued' AND a.state='pending' AND a.expires_at>$11) OR
                 (t.state IN ('running','submitting') AND a.state='approved')) LIMIT 65`,
          [scope,generation,tenant,actor,workspace,driverId,sources.slack.installation,sources.slack.room+':',
            sources.feishu.installation,sources.feishu.room+':',state.now]);
        if(rows.rows.length>capacity)return null;
        const source=rows.rows.find(r=>r.id===id);if(!source)return null;
        const best=chooseImAssociation(source,rows.rows.filter(row=>row.channel!==source.channel).map(row=>({id:row.id,channel:row.channel,label:row})));
        return best?{taskId:best.id,channel:best.channel}:null;
      });
    }
    return {recordFreshSignedRoot,preview};
  }
  async function matches(generation:number,disabled:boolean){
    if(!generationOk(generation)||!generation)return false;
    return (await db.query('SELECT 1 FROM rundo_runtime_im_review_scopes WHERE scope=$1 AND generation=$2 AND '+
      (disabled?'binding IS NULL':'binding=$3'),[scope,generation,...(disabled?[]:[binding])])).rows.length===1;
  }
  return {matches,activate:(expectedGeneration:number)=>rotate(expectedGeneration,false),
    deactivate:(expectedGeneration:number)=>rotate(expectedGeneration,true),attach};
}
