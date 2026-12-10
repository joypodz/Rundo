import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Principal} from '@rundo/protocol/ingress-contract';

type Mode='steer'|'queue';
type Source=Readonly<{registration:string;nativeCardBinding?:string;installation:string;chat:string;driverId:string}>;
type Host=Readonly<{workspace:string;configurationRevision:string;live(who:Principal,externalId:string):boolean}>;
type Snapshot={text:string;runId:string;workspace:string;taskId:string;id:string};
type Review=Snapshot & {mode:Mode;expiresAt:number;digest:string};
const hash=(values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
/** Private SQLite capability. No historical rows are backfilled and no SQL 'approved' row
 * ever exposes a native grant to another runner or an older binary. */
export function sqliteFeishuReviewedTurns(db:DatabaseSync,bound:Source,host:Host,clock=Date.now){
  if(!bound.nativeCardBinding||host.workspace==='default')throw Error('缺少本机飞书工作区登记');
  db.exec(`CREATE TABLE IF NOT EXISTS runtime_feishu_turn_pins(
    id TEXT PRIMARY KEY REFERENCES runtime_feishu_reviews(id),run_id TEXT NOT NULL,workspace TEXT NOT NULL,
    revision TEXT NOT NULL,card TEXT NOT NULL,binding TEXT NOT NULL,mode TEXT,digest TEXT,expires_at INTEGER,
    cancel_spent INTEGER NOT NULL DEFAULT 0,prompt_spent INTEGER NOT NULL DEFAULT 0,
    CHECK((mode IS NULL AND digest IS NULL AND expires_at IS NULL) OR
      (mode IN ('steer','queue') AND digest IS NOT NULL AND expires_at IS NOT NULL))
  ) WITHOUT ROWID;`);
  function tx<T>(op:()=>T){db.exec('BEGIN IMMEDIATE');try{const v=op();db.exec('COMMIT');return v;}catch(e){db.exec('ROLLBACK');throw e;}}
  function now(){
    const t=clock();if(!Number.isSafeInteger(t)||t<0||t>Number.MAX_SAFE_INTEGER-60_000)throw Error('时钟无效');
    return Number(db.prepare('UPDATE runtime_followup_clock SET watermark=MAX(watermark,?) WHERE singleton=1 RETURNING watermark').get(t)?.watermark);
  }
  function current(who:Principal,id:string,taskId:string,card:string):Snapshot|undefined{
    const row=db.prepare(`SELECT r.id,t.id AS taskId,r.body AS text,t.external_id AS runId,n.workspace
      FROM runtime_feishu_reviews r JOIN runtime_tasks t ON t.id=r.task_id JOIN runtime_session_nodes n ON n.task_id=t.id
      JOIN runtime_feishu_review_bindings b ON b.task_id=t.id JOIN runtime_feishu_live_cards c ON c.id=t.id
      JOIN runtime_intake_receipts i ON i.task_id=t.id AND i.state='sent'
      WHERE r.id=? AND t.id=? AND t.tenant=? AND t.actor=? AND r.body IS NOT NULL AND t.channel='feishu'
        AND t.installation=? AND t.driver_id=? AND b.registration=? AND c.installation=t.installation AND c.thread=t.thread
        AND c.child=? AND c.binding=? AND n.workspace=? AND n.root_id=t.id AND n.mode='direct'
        AND t.state='running' AND t.cancel_pending=0 AND t.external_id IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM runtime_tasks other WHERE other.id<>t.id AND other.tenant=t.tenant
          AND other.channel=t.channel AND other.installation=t.installation AND other.thread=t.thread)
        AND NOT EXISTS(SELECT 1 FROM runtime_final_receipts f WHERE f.task_id=t.id AND f.external_id=t.external_id)
        AND NOT EXISTS(SELECT 1 FROM runtime_operator_controls o WHERE o.tenant=t.tenant AND o.actor=t.actor AND
          (o.pause_starts=1 OR EXISTS(SELECT 1 FROM json_each(o.channels) WHERE value='feishu')))`)
      .get(id,taskId,who.tenant,who.actor,bound.installation,bound.driverId,bound.registration,card,bound.nativeCardBinding!,host.workspace) as Snapshot|undefined;
    return row&&host.live(who,row.runId)?row:undefined;
  }
  function pinned(who:Principal,id:string,taskId:string){
    const p=db.prepare('SELECT * FROM runtime_feishu_turn_pins WHERE id=? AND revision=? AND workspace=? AND binding=?')
      .get(id,host.configurationRevision,host.workspace,bound.nativeCardBinding!);
    if(!p)return;
    const row=current(who,id,taskId,String(p.card));return row&&row.runId===p.run_id?{row,p}:undefined;
  }
  function stamp(who:Principal,row:Snapshot,mode:Mode,expiresAt:number){
    return hash(['rundo/signed-feishu-turn/v1',who.tenant,who.actor,bound.registration,bound.nativeCardBinding,
      host.configurationRevision,row.workspace,row.taskId,row.id,row.runId,row.text,mode,expiresAt]);
  }
  function valid(who:Principal,id:string,taskId:string,runId:string,at:number){
    const x=pinned(who,id,taskId);if(!x||x.row.runId!==runId||Number(x.p.expires_at)<=at)return;
    const mode=x.p.mode;if(mode!=='queue'&&mode!=='steer')return;
    const expiresAt=Number(x.p.expires_at),digest=stamp(who,x.row,mode,expiresAt);
    if(x.p.digest===digest)return {...x.row,mode,expiresAt,digest};
  }
  const hasSlot=(task:string,run:string)=>{
    const usage=db.prepare(`SELECT count(*) AS total,
      count(*) FILTER(WHERE run_id=? AND state='inserted') AS sent,
      count(*) FILTER(WHERE run_id=? AND state IN ('claimed','uncertain')) AS busy
      FROM runtime_followups WHERE task_id=?`).get(run,run,task);
    const cap=db.prepare('SELECT maximum FROM runtime_followup_limits WHERE task_id=? AND run_id=?').get(task,run);
    return Number(usage?.total)<32&&Number(usage?.busy)===0&&(!cap||Number(usage?.sent)<Number(cap.maximum));
  };
  return {
    capture(who:Principal,id:string,task:string,card:string){
      const s=current(who,id,task,card);
      if(s)db.prepare('INSERT INTO runtime_feishu_turn_pins(id,run_id,workspace,revision,card,binding) VALUES(?,?,?,?,?,?)')
        .run(id,s.runId,s.workspace,host.configurationRevision,card,bound.nativeCardBinding!);
    },
    describe(who:Principal,id:string,task:string){
      const v=pinned(who,id,task);
      if(v?.p.digest===null&&hasSlot(task,v.row.runId))return {canForward:true as const};
      // Only the owning, registration-scoped inbox calls this projection. A task reaching
      // terminal must not erase its independent human receipt or claim a delivery occurred.
      const s=db.prepare(`SELECT p.expires_at AS expiresAt,f.state FROM runtime_feishu_turn_pins p
        LEFT JOIN runtime_followups f ON f.id=p.id WHERE p.id=? AND p.digest IS NOT NULL
        AND p.revision=? AND p.binding=?`).get(id,host.configurationRevision,bound.nativeCardBinding!);
      if(!s)return {};
      const state=s.state??(Number(s.expiresAt)<=clock()?'expired':v?'authorized':'unavailable');
      return {forwardState:state};
    },
    preview(who:Principal,id:string,task:string,mode:Mode){return tx(()=>{
      const v=pinned(who,id,task);if(!v||v.p.digest!==null||!hasSlot(task,v.row.runId))return;
      const expiresAt=now()+30_000;return {...v.row,mode,expiresAt,digest:stamp(who,v.row,mode,expiresAt)};
    });},
    confirm(who:Principal,t:Review){return tx(()=>{
      const v=pinned(who,t.id,t.taskId),at=now();
      if(!v||t.runId!==v.row.runId||t.expiresAt<=at||t.expiresAt>at+30_000||stamp(who,v.row,t.mode,t.expiresAt)!==t.digest)return false;
      if(v.p.digest!==null)return v.p.digest===t.digest;
      if(!hasSlot(t.taskId,v.row.runId))return false;
      return db.prepare('UPDATE runtime_feishu_turn_pins SET mode=?,digest=?,expires_at=? WHERE id=? AND digest IS NULL')
        .run(t.mode,t.digest,t.expiresAt,t.id).changes===1;
    });},
    // Called synchronously inside SqliteRuntimeFollowups.claim's write transaction AFTER
    // checking live handle, uncertainty and cap. An ordinary/disabled runner can't claim this offer.
    claim(who:Principal,task:string,runId:string,at:number){
      const rows=db.prepare(`SELECT p.id FROM runtime_feishu_turn_pins p JOIN runtime_feishu_reviews r ON r.id=p.id
        WHERE r.task_id=? AND p.run_id=? AND p.digest IS NOT NULL AND p.expires_at>? AND r.body IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM runtime_followups f WHERE f.id=p.id)
        ORDER BY CASE p.mode WHEN 'steer' THEN 0 ELSE 1 END,r.seq LIMIT 64`).all(task,runId,at);
      const count=Number(db.prepare('SELECT COUNT(*) AS n FROM runtime_followups WHERE task_id=?').get(task)?.n);
      if(count>=32)return;
      for(const r of rows){
        const v=valid(who,String(r.id),task,runId,at);if(!v)continue;
        const result=db.prepare(`INSERT INTO runtime_followups(id,task_id,run_id,request_id,mode,text,digest,expires_at,state)
          VALUES(?,?,?,?,?,?,?,?,'claimed') ON CONFLICT DO NOTHING`).run(v.id,task,runId,'feishu-native:'+v.id,v.mode,'',v.digest,v.expiresAt);
        if(result.changes===1)return {id:v.id,mode:v.mode as Mode,text:v.text,reviewedNative:true as const};
      }
    },
    spend(who:Principal,id:string,task:string,runId:string,at:number,stage:'cancel'|'prompt'){
      const v=valid(who,id,task,runId,at);if(!v||stage==='cancel'&&v.mode!=='steer')return false;
      const field=stage==='cancel'?'cancel_spent':'prompt_spent';
      return db.prepare('UPDATE runtime_feishu_turn_pins SET '+field+'=1 WHERE id=? AND '+field+'=0 AND prompt_spent=0').run(id).changes===1;
    },
  };
}
