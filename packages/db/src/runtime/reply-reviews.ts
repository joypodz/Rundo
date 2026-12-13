import type {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import type {Principal} from '@rundo/protocol';
import {outputRetention} from '@rundo/protocol/execution';
import {decideReplyReview,type ReplyView,type ReplyDecision,type ReplyOpinion} from '@rundo/core';
import type {RuntimePostgres} from './postgres.ts';
import type {PromptHost} from './local-prompts.ts';

type Scope=Pick<PromptHost,'tenant'|'actor'|'workspace'|'configurationRevision'|'profiles'>;
type Result=ReplyView|undefined;
export type ReplyReviews=(who:Principal,id:string,change?:ReplyDecision)=>Result|Promise<Result>;
type Prefix='runtime_'|'rundo_runtime_';
export function replyReviewMigration(prefix:Prefix){
  // Append a small scoped opinion, never duplicate messages, task inputs or agent output.
  return `CREATE TABLE IF NOT EXISTS ${prefix}reply_reviews(
    task_id TEXT NOT NULL REFERENCES ${prefix}tasks(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK(revision>0),target TEXT NOT NULL CHECK(length(target)=64),
    opinion TEXT NOT NULL CHECK(opinion IN ('accepted','needs_changes','unreviewed')),
    reviewed_at BIGINT NOT NULL CHECK(reviewed_at>=0),PRIMARY KEY(task_id,revision)
  );`;
}
type Frame={run:string;input:string;grant_id:string;approval:string;registration:string;receipt:string;
  seq:number;body:string;size:number;message_id:string;target:string|null;revision:number|null;opinion:ReplyOpinion|null};

function facts(p:Prefix){
  const pg=p==='rundo_runtime_';
  const params=pg?['$1','$2','$3','$4']:['?','?','?','?'];
  return `SELECT t.external_id AS run,t.message_id AS input,a.id AS grant_id,a.action_digest AS approval,
    COALESCE(s.revision,b.revision) AS registration,f.status AS receipt,
    o.seq,o.body,o.size,o.message_id,r.revision,r.target,r.opinion
    FROM ${p}tasks t
    JOIN ${p}${pg?'task_workspaces':'session_nodes'} w ON w.task_id=t.id
    JOIN ${p}approvals a ON a.task_id=t.id AND a.state='approved'
    JOIN ${p}final_receipts f ON f.task_id=t.id AND f.external_id=t.external_id
    JOIN ${p}output o ON o.task_id=t.id AND o.external_id=t.external_id
    LEFT JOIN ${p}local_prompts b ON b.task_id=t.id AND b.workspace=w.workspace
    LEFT JOIN ${p}acp_selections s ON s.task_id=t.id
    LEFT JOIN ${p}reply_reviews r ON r.task_id=t.id AND r.revision=(
      SELECT max(previous.revision) FROM ${p}reply_reviews previous WHERE previous.task_id=t.id)
    WHERE t.tenant=${params[0]} AND t.actor=${params[1]} AND t.id=${params[2]} AND w.workspace=${params[3]}
      AND t.state='succeeded' AND t.driver_id='local-acp' AND t.channel='web' AND t.installation='runtime' AND t.thread='direct'
      AND ((s.task_id IS NULL AND b.spent=${pg?'true':'1'}) OR (s.claim_id IS NOT NULL AND
        (b.task_id IS NULL OR b.revision=s.revision) AND EXISTS(
          SELECT 1 FROM ${p}acp_prompt_permits permit WHERE permit.task_id=t.id AND permit.claim_id=s.claim_id)))
      AND NOT EXISTS(SELECT 1 FROM ${p}incomplete_output i WHERE i.task_id=t.id AND i.external_id=t.external_id)
      ${pg?'':`AND w.parent_id IS NULL AND w.root_id=t.id AND w.mode='direct'
      AND NOT EXISTS(SELECT 1 FROM runtime_followups u WHERE u.task_id=t.id AND u.run_id=t.external_id
        AND u.state NOT IN ('inserted','rejected','expired'))`}
    ORDER BY o.seq LIMIT ${outputRetention.maxFrames+1}`;
}
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
function review(host:Scope,id:string,frames:Frame[],request?:ReplyDecision){
  const first=frames[0];
  if(!first||frames.length>outputRetention.maxFrames||first.registration!==host.configurationRevision&&
    !host.profiles?.some(p=>p.revision===first.registration))return;
  try{if(JSON.parse(first.receipt)?.state!=='succeeded')return;}catch{return;}
  let bytes=0;
  for(const [index,f] of frames.entries()){
    if(f.seq!==index+1||!f.body||!f.body.isWellFormed()||f.body.includes('\0')||
      f.size!==Buffer.byteLength(f.body)||(bytes+=f.size)>outputRetention.maxBytes)return;
  }
  const text=frames.map(f=>f.body).join('');
  if(!text.trim())return;
  const target=digest(JSON.stringify(['visible-reply/v1',host.tenant,host.actor,host.workspace,id,
    first.registration,first.input,first.grant_id,first.approval,first.run,first.receipt,
    frames.map(f=>[f.seq,f.message_id,f.body])]));
  if(first.target!==null&&first.target!==target)return;
  const current:ReplyView={target,through:frames.length,revision:first.revision??0,opinion:first.opinion??'unreviewed'};
  const next=request?decideReplyReview(current,digest(text),request):current;
  return next?{value:next,write:next.revision!==current.revision}:undefined;
}
function payload(id:string,v:ReplyView,clock:()=>number){
  const at=clock();
  if(!Number.isSafeInteger(at)||at<0)throw Error('无效的记录时间');
  return [id,v.revision,v.target,v.opinion,at];
}
export function sqliteReplyReviews(db:DatabaseSync,host:Scope,clock:()=>number=Date.now):ReplyReviews{
  db.exec(replyReviewMigration('runtime_'));
  const load=db.prepare(facts('runtime_'));
  const save=db.prepare('INSERT INTO runtime_reply_reviews VALUES(?,?,?,?,?)');
  return (who,id,request)=>{
    if(who.tenant!==host.tenant||who.actor!==host.actor)return;
    if(request)db.exec('BEGIN IMMEDIATE');
    try{
      const rows=load.all(who.tenant,who.actor,id,host.workspace) as unknown as Frame[];
      const result=review(host,id,rows,request);
      if(result?.write)save.run(...payload(id,result.value,clock));
      if(request)db.exec('COMMIT');
      return result?.value;
    }catch(error){if(request)db.exec('ROLLBACK');throw error;}
  };
}
export function postgresReplyReviews(db:RuntimePostgres,host:Scope,clock:()=>number=Date.now):ReplyReviews{
  const sql=facts('rundo_runtime_');
  return async(who,id,request)=>{
    if(who.tenant!==host.tenant||who.actor!==host.actor)return;
    const args=[who.tenant,who.actor,id,host.workspace];
    if(!request)return review(host,id,(await db.query<Frame>(sql,args)).rows)?.value;
    return db.transaction(async tx=>{
      // Serialize competing tabs on the original task, then re-read the latest decision.
      if(!(await tx.query('SELECT 1 FROM rundo_runtime_tasks WHERE tenant=$1 AND actor=$2 AND id=$3 FOR UPDATE',args.slice(0,3))).rows.length)return;
      const result=review(host,id,(await tx.query<Frame>(sql,args)).rows,request);
      if(result?.write)await tx.query('INSERT INTO rundo_runtime_reply_reviews VALUES($1,$2,$3,$4,$5)',payload(id,result.value,clock));
      return result?.value;
    });
  };
}
