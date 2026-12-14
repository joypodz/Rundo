import {createHash} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import type {Inbound,Principal,RunState} from '@rundo/protocol';
import {RemoteStatus,outputRetention} from '@rundo/protocol/execution';
import type {OriginRoute,OriginChannel,QuickQuestion,ReplyEvidence} from '@rundo/core';
import type {StatusDeliveryState} from './status-delivery.ts';
import type {RuntimePostgres} from './postgres.ts';

type Prefix='runtime_'|'rundo_runtime_';
/** A new authenticated root opts in at intake. No backfill from old history.
 * 0 = active, 1 = terminal waiting for a delivery claim, 2 = history.
 * Triggered in the same transaction on every terminal path, including recovery. */
export function originMigration(p:Prefix){
  const finish=`UPDATE ${p}origin_routes SET lane=CASE WHEN mode<>'manual' AND EXISTS(
      SELECT 1 FROM ${p}approvals a WHERE a.task_id=NEW.id AND a.state='approved'
    ) THEN 1 ELSE 2 END WHERE task_id=NEW.id AND lane=0;`;
  const when="NEW.channel<>'web' AND NEW.state IN ('succeeded','failed','cancelled') AND OLD.state<>NEW.state";
  return `CREATE TABLE IF NOT EXISTS ${p}origin_routes(
    task_id text PRIMARY KEY REFERENCES ${p}tasks(id) ON DELETE CASCADE,
    binding text NOT NULL, seal text NOT NULL,
    audience text NOT NULL CHECK(audience IN ('direct','group')),
    mode text NOT NULL CHECK(mode IN ('manual','status','answer')),
    created_at bigint NOT NULL, lane integer NOT NULL DEFAULT 0 CHECK(lane BETWEEN 0 AND 2),
    delivered text CHECK(delivered IN ('status','answer')),
    CHECK(audience='direct' OR mode<>'answer')
  );
  CREATE TABLE IF NOT EXISTS ${p}origin_reminders(
    task_id text PRIMARY KEY REFERENCES ${p}origin_routes(task_id) ON DELETE CASCADE,
    seal text NOT NULL, hidden integer NOT NULL CHECK(hidden IN (0,1))
  );
  CREATE TABLE IF NOT EXISTS ${p}origin_inputs(
    event_key text PRIMARY KEY, binding text NOT NULL, kind text NOT NULL,
    thread text NOT NULL, expires_at bigint NOT NULL, seal text,
    state text NOT NULL CHECK(state IN ('task','pending','reserved','review','sent'))
  );
  CREATE INDEX IF NOT EXISTS ${p}origin_inputs_due ON ${p}origin_inputs(binding,expires_at,event_key) WHERE state='pending';
  CREATE INDEX IF NOT EXISTS ${p}origin_activity ON ${p}origin_routes(binding,lane,created_at DESC,task_id DESC);
  CREATE INDEX IF NOT EXISTS ${p}origin_ready ON ${p}origin_routes(binding,created_at,task_id) WHERE lane=1;
  ${p==='runtime_'?`CREATE TRIGGER IF NOT EXISTS runtime_origin_terminal AFTER UPDATE OF state ON runtime_tasks
    WHEN ${when} BEGIN ${finish} END;`:`CREATE OR REPLACE FUNCTION rundo_runtime_origin_terminal() RETURNS trigger LANGUAGE plpgsql AS $origin$
    BEGIN ${finish} RETURN NULL; END
    $origin$;
    DROP TRIGGER IF EXISTS rundo_runtime_origin_done ON rundo_runtime_tasks;
    CREATE TRIGGER rundo_runtime_origin_done AFTER UPDATE OF state ON rundo_runtime_tasks
    FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION rundo_runtime_origin_terminal();`}`;
}

/** A callback and its redeliveries must never become both a shortcut and a
 * task. The key intentionally excludes mutable text and the transport push id. */
export function originInputKey(tenant:string,event:Source){
  return createHash('sha256').update(JSON.stringify([tenant,event.channel,event.installation,event.messageId])).digest('hex');
}
function questionSeal(binding:string,key:string,kind:QuickQuestion,thread:string,expires:number){
  return createHash('sha256').update(JSON.stringify(['question-v1',binding,key,kind,thread,expires])).digest('hex');
}
type Source=Pick<Inbound,'channel'|'installation'|'thread'|'messageId'>;
function seal(route:OriginRoute,who:Principal,event:Source,driver:string,workspace:string,id:string,approval:string,digest:string){
  return createHash('sha256').update(JSON.stringify(['origin-v1',route.binding,route.audience,route.mode,
    who.tenant,who.actor,workspace,driver,event.channel,event.installation,event.thread,event.messageId,id,approval,digest])).digest('hex');
}
export function originValues(route:OriginRoute,who:Principal,event:Source,driver:string,workspace:string,id:string,approval:string,digest:string,now:number){
  if(!/^[a-f0-9]{64}$/.test(route.binding)||!['dingtalk','slack','telegram','feishu'].includes(event.channel)||
    route.mode==='answer'&&(route.audience!=='direct'||event.channel==='slack'))throw Error('原会话登记无效');
  return [id,route.binding,seal(route,who,event,driver,workspace,id,approval,digest),route.audience,route.mode,now];
}

export type OriginScope=Readonly<{owner:Principal;driver:string;workspace:string;bindings:Partial<Record<OriginChannel,string>>;
  automatic?:Partial<Record<OriginChannel,'status'|'answer'>>;groupNames?:Readonly<Record<string,string>>;pending?:()=>readonly string[]}>;
type Row=OriginRoute&Source&{
  channel:OriginChannel;id:string;state:RunState;externalId:string|null;cancelPending:number;
  created:number|string;seal:string;approval:string;digest:string;approved:string;lane:number;reminderHidden?:number|boolean;delivery?:StatusDeliveryState;delivered:'status'|'answer'|null;
};
export type OriginItem=Readonly<{
  id:string;state:RunState;source:OriginChannel;audience:OriginRoute['audience'];mode:OriginRoute['mode'];
  createdAt:number;groupName?:string;delivered?:'status'|'answer';delivery?:StatusDeliveryState;reminderHidden?:boolean;attention:'task'|'delivery'|null;cancellationRequested:boolean;
}>;
type Cursor={created:number;id:string};
type Lane='attention'|'running'|'history';
type Values=(number|string)[];
type Query=<T>(sql:string,args:Values)=>Promise<T[]>;
type Filter={lane:Lane;after?:Cursor;source?:OriginChannel;receipts?:boolean}|{id:string}|{ready:OriginChannel;now:number}|{summary:true;thread?:string;reviews?:boolean};

function select(scope:OriginScope,p:Prefix,opts:Filter){
  const pg=p==='rundo_runtime_';
  const args:Values=[];
  const bind=(arg:string|number)=>{args.push(arg);return '?';};
  const channel='ready' in opts?opts.ready:'lane' in opts?opts.source:'thread' in opts&&opts.thread?'dingtalk':undefined;
  const keys=channel?[scope.bindings[channel]]:Object.values(scope.bindings);
  const bindings=keys.filter((x):x is string=>!!x);
  if(!bindings.length)return;
  const summary='summary' in opts;
  // Only task IDs from live reviews participate, before grouping or paging.
  // Permissions and their content are not stored in the inbox.
  const reviews=summary&&opts.reviews;
  const receipts='lane' in opts&&opts.receipts&&opts.lane!=='running';
  const pending=summary&&!reviews||'lane' in opts&&opts.lane!=='history'?scope.pending?.()??[]:[];
  function attention(){
    const queued="(t.state='queued' AND a.state='pending')";
    return pending.length?`(${queued} OR (t.state='running' AND ${pg?'NOT t.cancel_pending':'t.cancel_pending=0'}
      AND t.id IN (${pending.map(bind).join(',')})))`:queued;
  }
  const counts=reviews?`t.channel,r.audience,'attention' AS bucket,COUNT(*) AS amount`:summary?`t.channel,r.audience,CASE WHEN ${attention()} THEN 'attention' ELSE 'running' END AS bucket,COUNT(*) AS amount`:'';
  args.push(scope.owner.tenant,scope.owner.actor,scope.driver,scope.workspace);
  const join=pg?'JOIN':'CROSS JOIN';
  // SQLite otherwise starts with the tenant-wide task index. Seek the
  // current installation and lane first, including on an unanalyzed DB.
  const index=pg||'id' in opts?'':('ready' in opts?'INDEXED BY runtime_origin_ready':'INDEXED BY runtime_origin_activity');
  // The delivery exception queue starts from the partial index, never the
  // lifetime of a channel. It is read-only and carries no message bodies.
  const fromReviews=`${p}status_delivery d ${pg?'':'INDEXED BY runtime_status_review'} ${join} ${p}origin_routes r ON r.task_id=d.task_id`;
  const hidden=`EXISTS(SELECT 1 FROM ${p}origin_reminders m WHERE m.task_id=r.task_id AND m.seal=r.seal AND m.hidden=1)`;
  const base=(review=false)=>`SELECT ${summary?counts:`t.id,t.channel,t.installation,t.thread,t.message_id AS "messageId",t.external_id AS "externalId",
    t.state,${pg?'t.cancel_pending::int':'t.cancel_pending'} AS "cancelPending",a.id AS approval,a.action_digest AS digest,a.state AS approved,
    r.lane,r.binding,r.seal,r.audience,r.mode,r.delivered,r.created_at AS created
    ${receipts||'id' in opts?`,${hidden} AS "reminderHidden"`:''}${receipts?`,
    (SELECT delivery.state FROM ${p}status_delivery delivery WHERE delivery.task_id=t.id) AS delivery`:''}`}
    FROM ${review?fromReviews:`${p}origin_routes r ${index}`}
    ${join} ${p}tasks t ON t.id=r.task_id
    ${join} ${p}approvals a ON a.task_id=t.id
    ${join} ${pg?'rundo_runtime_task_workspaces':'runtime_session_nodes'} n ON n.task_id=t.id
    WHERE t.tenant=? AND t.actor=? AND t.driver_id=? AND n.workspace=?
    ${pg?'':"AND n.parent_id IS NULL AND n.mode='direct'"}${review?` AND d.state='review' AND r.lane=2 AND NOT ${hidden}`:''}`;
  if('lane' in opts){
    // Merge at most one page from each ordered index range. An IN clause
    // followed by a global sort would read the entire lifetime of the agent.
    const history=opts.lane==='history';
    const scopeArgs=args.slice();
    const filter=history?'':' AND '+(opts.lane==='attention'?'':'NOT ')+attention();
    const after=opts.after?' AND (r.created_at,r.task_id)<('+bind(opts.after.created)+','+bind(opts.after.id)+')':'';
    const pages=bindings.flatMap(key=>(history?[1,2]:[0]).map(lane=>({
      query:base()+filter+after+' AND r.binding=? AND r.lane=? ORDER BY r.created_at DESC,r.task_id DESC LIMIT 41',
      args:[...args,key,lane],
    })));
    if(receipts&&opts.lane==='attention')pages.push({
      query:base(true)+after+' AND r.binding IN ('+bindings.map(()=>'?').join(',')+') ORDER BY r.created_at DESC,r.task_id DESC LIMIT 41',
      args:[...scopeArgs,...(opts.after?[opts.after.created,opts.after.id]:[]),...bindings],
    });
    if(pages.length===1)return pages[0];
    const branches=pages.map(page=>'SELECT * FROM ('+page.query+') AS part');
    return {query:branches.join(' UNION ALL ')+' ORDER BY created DESC,id DESC LIMIT 41',args:pages.flatMap(page=>page.args)};
  }
  const where=base(Boolean(reviews))+' AND r.binding IN ('+bindings.map(bind).join(',')+')';
  const query='ready' in opts?where+` AND r.lane=1 AND t.channel=${bind(opts.ready)} AND a.state='approved'
    AND t.state IN ('succeeded','failed','cancelled')
    AND NOT EXISTS(SELECT 1 FROM ${p}intake_receipts i WHERE i.task_id=t.id AND i.state IN ('pending','reserved') AND i.expires_at>${bind(opts.now)})
    ORDER BY r.created_at,r.task_id LIMIT 1`:'id' in opts?where+' AND t.id='+bind(opts.id):
    where+(reviews?'':' AND r.lane=0')+(opts.thread?" AND t.channel='dingtalk' AND t.thread="+bind(opts.thread):'')+
    ' GROUP BY t.channel,r.audience,bucket';
  return {query,args};
}

function valid(scope:OriginScope,row:Row){
  return scope.bindings[row.channel]===row.binding&&seal(row,scope.owner,row,scope.driver,scope.workspace,row.id,row.approval,row.digest)===row.seal;
}
function item(scope:OriginScope,row:Row):OriginItem{
  // A registration may withhold delivery or narrow it, never upgrade it.
  const current=scope.automatic?.[row.channel];
  const mode=!scope.automatic||row.mode==='manual'?row.mode:!current?'manual':current==='answer'?row.mode:'status';
  const groupName=row.channel==='dingtalk'&&row.audience==='group'&&row.thread.startsWith('group:')?
    scope.groupNames?.[row.thread.slice(6)]:undefined;
  return {id:row.id,state:row.state,source:row.channel,audience:row.audience,mode,createdAt:Number(row.created),
    ...(groupName?{groupName}:{}),
    ...(row.delivered?{delivered:row.delivered}:{}),...(row.delivery?{delivery:row.delivery}:{}),
    ...(row.reminderHidden?{reminderHidden:true}:{}),
    attention:row.delivery==='review'&&!row.reminderHidden?'delivery':row.state==='queued'&&row.approved==='pending'?'task':null,cancellationRequested:Boolean(row.cancelPending)};
}

function origins(all:Query,scope:OriginScope,p:Prefix){
  const find=async<T=Row>(opts:Filter)=>{
    const q=select(scope,p,opts);
    return q?all<T>(q.query,q.args):[];
  };
  return {
    owns:(who:Principal)=>who.actor===scope.owner.actor&&who.tenant===scope.owner.tenant,
    async summary(thread?:string,receipts=false){
      type Count={channel:OriginChannel;audience:OriginRoute['audience'];bucket:Exclude<Lane,'history'>;amount:number|string};
      const [active,reviews]=await Promise.all([find<Count>({summary:true,thread}),
        receipts&&!thread?find<Count>({summary:true,reviews:true}):[]]);
      const rows=active.map(r=>({source:r.channel,audience:r.audience,lane:r.bucket,count:Number(r.amount)}));
      for(const r of reviews){
        const prior=rows.find(row=>row.source===r.channel&&row.audience===r.audience&&row.lane===r.bucket);
        if(prior)prior.count+=Number(r.amount);
        else rows.push({source:r.channel,audience:r.audience,lane:r.bucket,count:Number(r.amount)});
      }
      return rows;
    },
    async enqueueQuestion(event:Inbound,kind:QuickQuestion,now:number){
      const binding=scope.bindings.dingtalk;
      if(!binding||event.channel!=='dingtalk'||!Number.isSafeInteger(now)||now<0)throw Error('原会话登记无效');
      const key=originInputKey(scope.owner.tenant,event),expires=now+120_000;
      return (await all(`INSERT INTO ${p}origin_inputs(event_key,binding,kind,thread,expires_at,seal,state)
        VALUES(?,?,?,?,?,?,'pending') ON CONFLICT DO NOTHING RETURNING event_key`,
        [key,binding,kind,event.thread,expires,questionSeal(binding,key,kind,event.thread,expires)])).length===1;
    },
    async takeQuestion(now:number){
      const binding=scope.bindings.dingtalk;
      if(!binding)return;
      const [next]=await all<{key:string}>(`SELECT event_key AS key FROM ${p}origin_inputs
        WHERE binding=? AND state='pending' AND expires_at>? ORDER BY expires_at,event_key LIMIT 1`,[binding,now]);
      if(!next)return;
      const [question]=await all<{kind:QuickQuestion;thread:string;expires:number|string;seal:string}>(`UPDATE ${p}origin_inputs SET state='reserved'
        WHERE event_key=? AND binding=? AND state='pending' AND expires_at>? RETURNING kind,thread,expires_at AS expires,seal`,[next.key,binding,now]);
      if(question&&question.seal===questionSeal(binding,next.key,question.kind,question.thread,Number(question.expires)))
        return {kind:question.kind,thread:question.thread,key:next.key};
    },
    async settleQuestion(key:string,state:'sent'|'review'){
      if(scope.bindings.dingtalk)await all(`UPDATE ${p}origin_inputs SET state=?,thread='',seal=NULL
        WHERE binding=? AND event_key=? AND state='reserved' RETURNING event_key`,[state,scope.bindings.dingtalk,key]);
    },
    async page(lane:Lane,after?:Cursor,source?:OriginChannel,receipts=false){
      const rows=await find({lane,after,source,receipts}),last=rows[39];
      return {items:rows.slice(0,40).filter(r=>valid(scope,r)).map(r=>item(scope,r)),
        ...(rows.length>40&&last?{after:last.created+'.'+last.id}:{})};
    },
    // Apply the same binding to bookmarked details, manual sends and intake
    // notices. Older channels can have pre-migration tasks, DingTalk cannot.
    async bound(task:{id:string;channel:string;installation:string;thread:string}){
      const [row]=await find({id:task.id});
      if(row)return valid(scope,row)&&row.channel===task.channel&&row.installation===task.installation&&row.thread===task.thread;
      if(task.channel==='dingtalk')return false;
      return !(await all('SELECT 1 FROM '+p+'origin_routes WHERE task_id=?',[task.id])).length;
    },
    async detail(id:string){
      const [row]=await find({id});
      return row&&valid(scope,row)?item(scope,row):undefined;
    },
    // A user preference is not delivery evidence. Bind it to the original
    // sealed route. It never alters a claim, receipt, or provider request.
    async hideReminder(id:string,channel:OriginChannel,audience:OriginItem['audience'],hidden:boolean){
      const [row]=await find({id});
      if(!row||!valid(scope,row)||row.lane!==2||row.channel!==channel||row.audience!==audience)return false;
      const result=await all(`INSERT INTO ${p}origin_reminders(task_id,seal,hidden)
        SELECT r.task_id,r.seal,? FROM ${p}origin_routes r
        JOIN ${p}status_delivery d ON d.task_id=r.task_id AND d.state='review'
        WHERE r.task_id=? AND r.binding=? AND r.seal=? AND r.lane=2
        ON CONFLICT(task_id) DO UPDATE SET seal=excluded.seal,hidden=excluded.hidden RETURNING task_id`,
        [hidden?1:0,id,row.binding,row.seal]);
      return result.length===1;
    },
    async confirmed(id:string,channel:OriginChannel,kind:'answer'|'status'){
      const binding=scope.bindings[channel];
      if(binding)await all(`UPDATE ${p}origin_routes SET delivered=?
        WHERE task_id=? AND binding=? AND lane=2 AND delivered IS NULL
        AND EXISTS(SELECT 1 FROM ${p}status_delivery d WHERE d.task_id=? AND d.state='sent') RETURNING task_id`,
        [kind,id,binding,id]);
    },
    async take(ready:OriginChannel,now:number,allowAnswer=true){
      const [row]=await find({ready,now});
      if(!row)return;
      // Compete with other processes and manual send-status for ONE unique
      // receipt. A crash between the INSERT and retiring the index entry only
      // leaves a stale hint. No subsequent claimant can repeat the send.
      const matched=valid(scope,row);
      const reserved=await all(`INSERT INTO ${p}status_delivery(task_id,state)
        VALUES(?,?) ON CONFLICT DO NOTHING RETURNING task_id`,[row.id,matched?'reserved':'review']);
      await all(`UPDATE ${p}origin_routes SET lane=2 WHERE task_id=? AND lane=1 AND binding=? RETURNING task_id`,[row.id,row.binding]);
      if(!reserved.length||!matched)return;
      const route={binding:row.binding,audience:row.audience,mode:row.mode};
      const task={id:row.id,tenant:scope.owner.tenant,channel:row.channel,installation:row.installation,
        thread:row.thread,externalId:row.externalId,state:row.state};
      const evidence:ReplyEvidence={approved:row.approved==='approved',state:row.state,
        verified:false,complete:false,singleTurn:false,frames:[]};
      let facts=evidence;
      if(allowAnswer&&row.mode==='answer'&&row.audience==='direct'&&row.state==='succeeded'&&row.externalId&&!row.cancelPending){
        const args=[row.id,row.externalId];
        const followups=p==='runtime_'?`EXISTS(SELECT 1 FROM runtime_followups u WHERE u.task_id=f.task_id
          AND u.run_id=f.external_id AND u.state IN ('inserted','claimed','uncertain'))`:'FALSE';
        const [final]=await all<{status:string;incomplete:number|boolean;multiple:number|boolean}>(`SELECT f.status,
          EXISTS(SELECT 1 FROM ${p}incomplete_output i WHERE i.task_id=f.task_id AND i.external_id=f.external_id) AS incomplete,
          ${followups} AS multiple FROM ${p}final_receipts f WHERE f.task_id=? AND f.external_id=?`,args);
        if(final){
          let verified=false;
          try{verified=RemoteStatus.safeParse(JSON.parse(final.status)).data?.state==='succeeded';}
          catch{/* Corrupt evidence does not authorize an answer. */}
          const complete=!final.incomplete,singleTurn=!final.multiple;
          const frames=verified&&complete&&singleTurn?
            await all<{seq:number;messageId:string;text:string}>(`SELECT seq,message_id AS "messageId",body AS text
              FROM ${p}output WHERE task_id=? AND external_id=? ORDER BY seq LIMIT ${outputRetention.maxFrames+1}`,args):[];
          facts={...evidence,verified,complete,singleTurn,frames};
        }
      }
      // Revalidate the authority after acquiring the reservation and reading
      // any visible output. Never redirect a claim if the task changed.
      const [latest]=await find({id:row.id});
      if(!latest||!valid(scope,latest)||latest.seal!==row.seal||latest.approved!=='approved'||
        latest.state!==row.state||latest.externalId!==row.externalId||latest.cancelPending!==row.cancelPending)return;
      return {task,route,facts};
    },
  };
}
export type OriginStore=ReturnType<typeof origins>;
export function sqliteOrigins(db:DatabaseSync,scope:OriginScope){
  // A bounded set of statement shapes. Bind every identifier, cursor and
  // timestamp afresh. Never cache a result, principal decision or lease.
  const statements=new Map<string,ReturnType<DatabaseSync['prepare']>>();
  return origins(async<T>(sql:string,args:Values)=>{
    let statement=statements.get(sql);
    if(!statement){
      statement=db.prepare(sql);
      if(statements.size>=32)statements.delete(statements.keys().next().value!);
      statements.set(sql,statement);
    }
    return statement.all(...args) as unknown as T[];
  },scope,'runtime_');
}
export function postgresOrigins(db:RuntimePostgres,scope:OriginScope){
  return origins(async<T>(sql:string,args:Values)=>{
    let n=0;
    return (await db.query<T>(sql.replace(/\?/g,()=>'$'+(++n)),args)).rows;
  },scope,'rundo_runtime_');
}
