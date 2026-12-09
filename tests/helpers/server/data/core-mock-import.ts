import {createHmac} from 'node:crypto';
import {and,eq,like,sql} from '../../../../packages/db/test-dependencies.ts';
import type {PgDatabase,PgQueryResultHKT} from '../../../../packages/db/test-dependencies.ts';
import type {Principal} from '../../../../packages/protocol/src/index.ts';
import {approvals as coreApprovals,sessions,sessionEvents,users} from '../../../../packages/db/src/schema/core.ts';
import {Conflict,type Ledger} from './index.ts';

type Snapshot=NonNullable<ReturnType<Ledger['mockCoreTreeSnapshot']>>;
const allowedStates=['queued','submitting','running','cancel_requested','succeeded','failed','cancelled'];
const approvals=['pending','approved','rejected','expired','withdrawn'];
const maxSessions=9,maxEventsPerSession=50;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function status(row:Snapshot[number]):typeof sessions.$inferInsert.status{
  switch(row.state){
    case 'queued':return row.approval==='pending'?'waiting_approval':'planning';
    case 'submitting':case 'running':return 'running';
    case 'cancel_requested':return 'suspended'; // Pending intent is not cancelled.
    case 'succeeded':return 'completed';
    case 'failed':case 'cancelled':return row.state;
  }
  throw Error('不支持的 Mock 任务状态');
}

type OptIn={enabled:true;key:Buffer};
function scope(who:Principal,options:OptIn){
  if(options.enabled!==true||!Buffer.isBuffer(options.key)||options.key.length!==32)
    throw Error('模拟核心账本导入未启用或参数无效');
  const key=Buffer.from(options.key),{tenant,actor}=who;
  const mac=(parts:unknown[])=>createHmac('sha256',key).update(JSON.stringify(parts)).digest('hex');
  const pseudonym=(kind:string,...parts:unknown[])=>{
    const h=mac(['mock-core/v1',tenant,actor,kind,...parts]);
    return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
  };
  return {mac,pseudonym,userId:pseudonym('owner')};
}
function validEvent(seq:unknown,kind:unknown,state:unknown){
  return Number.isSafeInteger(seq)&&typeof kind==='string'&&['snapshot','state','approval'].includes(kind)&&
    typeof state==='string'&&(kind==='approval'?approvals:allowedStates).includes(state);
}
export type MockSnapshotSource={
  mockCoreTreeSnapshot(who:Principal,rootId:string):Snapshot|undefined|Promise<Snapshot|undefined>;
};

async function expectedSnapshot(source:MockSnapshotSource,who:Principal,rootId:string,options:OptIn){
  const {mac,pseudonym,userId}=scope(who,options);
  if(!uuid.test(rootId))throw Error('无效的 Mock 根任务标识');
  const snapshot=await source.mockCoreTreeSnapshot(who,rootId);
  if(!snapshot)return undefined;
  const prior=new Map<string,number>();
  if(snapshot.length<1||snapshot.length>maxSessions)throw new Conflict('Mock 任务树越界');
  const metadata=snapshot.map((row,index)=>{
    const {id,parentId,depth,state,approval,events}=row;
    const validRoot=index===0&&id===rootId&&parentId===null&&depth===0;
    const validChild=index>0&&parentId!==null&&(depth===1||depth===2)&&prior.get(parentId)===depth-1;
    if(!uuid.test(id)||prior.has(id)||(!validRoot&&!validChild)||!allowedStates.includes(state)||
      (approval!==null&&!approvals.includes(approval))||events.length<1||events.length>maxEventsPerSession)
      throw new Conflict('Mock 任务元数据或轨迹越界');
    prior.set(id,depth);
    return {id,parentId,depth,status:status(row),events:events.map(({seq,kind,state},i)=>{
      if(seq!==i+1||!validEvent(seq,kind,state))
        throw new Conflict('Mock 轨迹不是连续的公开状态');
      return {seq,kind,state};
    })};
  });
  const sessionId=(task:string)=>pseudonym('task',task),rootSessionId=sessionId(rootId);
  // A changed or shortened snapshot cannot silently replace a replay of the same source tree.
  const rootThreadId='mock-core:'+rootSessionId+':'+mac(['snapshot/v1',metadata]);
  // Compare raw (already bounded and validated) state/approval as well as the mapped status.
  const sourceSignature=mac(['source-read/v1',metadata,snapshot.map(row=>[row.state,row.approval])]);
  return {userId,metadata,sessionId,rootSessionId,rootThreadId,pseudonym,sourceSignature};
}

type ExpectedSnapshot=NonNullable<Awaited<ReturnType<typeof expectedSnapshot>>>;
const eventType=(kind:string)=>kind==='approval'?'approval' as const:'semantic_step' as const;

async function compareImportedRows<T extends PgQueryResultHKT>(database:PgDatabase<T>,expected:ExpectedSnapshot){
  const {metadata,rootThreadId,userId,sessionId,pseudonym}=expected;
  const taskRows=new Map(metadata.map(row=>[sessionId(row.id),row]));
  const pending=new Map(metadata.flatMap(row=>row.events.map(event=>[
    pseudonym('event',row.id,event.seq),{id:sessionId(row.id),event},
  ] as const)));
  const eventCount=pending.size;
  // A single scoped statement gives one destination snapshot, even with concurrent writes.
  // Oversized/corrupt payloads cannot escape the ledger or be read into a report.
  const rows=await database.select({
    id:sessions.id,parent:sessions.parentSessionId,depth:sessions.depth,status:sessions.status,
    mode:sessions.mode,agent:sessions.agentName,project:sessions.projectId,node:sessions.nodeId,
    lease:sessions.leaseExpiresAt,eventId:sessionEvents.id,type:sessionEvents.eventType,trace:sessionEvents.traceId,
    payload:sql<unknown>`case when octet_length(${sessionEvents.payload}::text) <= 1024 then ${sessionEvents.payload} else null end`,
    hasApproval:sql<boolean>`exists(select 1 from ${coreApprovals} where ${coreApprovals.sessionId}=${sessions.id})`,
  }).from(sessions).leftJoin(sessionEvents,eq(sessions.id,sessionEvents.sessionId))
    .where(and(eq(sessions.userId,userId),eq(sessions.rootThreadId,rootThreadId))).limit(maxSessions*maxEventsPerSession+1);
  const mismatch=()=>new Conflict('模拟核心账本不匹配或快照已过期');
  if(rows.length!==eventCount)throw mismatch();
  for(const row of rows){
    if(!row.eventId)throw mismatch();
    const task=taskRows.get(row.id),entry=pending.get(row.eventId);
    if(!task||!entry||entry.id!==row.id||
      row.parent!==(task.parentId?sessionId(task.parentId):null)||row.depth!==task.depth||row.status!==task.status||
      row.agent!=='preview-mock'||row.mode!=='readonly'||row.project!==null||row.node!==null||row.lease!==null||
      row.hasApproval!==false||row.type!==eventType(entry.event.kind)||row.trace!=='mock:'+row.id)throw mismatch();
    const event=row.payload as Record<string,unknown>|null;
    if(!event||Object.keys(event).length!==3||event.seq!==entry.event.seq||
      event.kind!==entry.event.kind||event.state!==entry.event.state)throw mismatch();
    pending.delete(row.eventId);
  }
  if(pending.size)throw mismatch();
  return {sessions:metadata.length,events:eventCount,matched:true as const};
}

/** Read-only dual read for this synthetic proof. Returns counts, never identity or payload. */
export async function verifyMockCoreTree<T extends PgQueryResultHKT>(
  destination:PgDatabase<T>,source:MockSnapshotSource,who:Principal,rootId:string,options:OptIn,
){
  const expected=await expectedSnapshot(source,who,rootId,options);
  if(!expected)return undefined;
  const result=await compareImportedRows(destination,expected);
  // Independent ledgers cannot share a transaction: refuse a changed source during the check.
  if((await expectedSnapshot(source,who,rootId,options))?.sourceSignature!==expected.sourceSignature)
    throw new Conflict('模拟核心账本不匹配或快照已过期');
  return result;
}

/** Independent proof path: an immutable, scoped metadata snapshot, not runtime migration. */
export async function importMockCoreTree<T extends PgQueryResultHKT>(
  destination:PgDatabase<T>,source:MockSnapshotSource,who:Principal,rootId:string,options:OptIn,
){
  const expected=await expectedSnapshot(source,who,rootId,options);
  if(!expected)return undefined;
  const {metadata,userId,sessionId,rootSessionId,rootThreadId,pseudonym,sourceSignature}=expected;
  const confirmSource=async()=>{
    if((await expectedSnapshot(source,who,rootId,options))?.sourceSignature!==sourceSignature)
      throw new Conflict('源 Mock 任务在导入期间已变化，未保存对照');
  };
  return destination.transaction(async tx=>{
    await tx.insert(users).values({id:userId}).onConflictDoNothing();
    // Serialize imports for this owner, including concurrent duplicate requests.
    await tx.select({id:users.id}).from(users).where(eq(users.id,userId)).for('update');
    const [existing]=await tx.select({userId:sessions.userId,rootThreadId:sessions.rootThreadId})
      .from(sessions).where(eq(sessions.id,rootSessionId));
    const eventCount=metadata.reduce((sum,row)=>sum+row.events.length,0);
    if(existing){
      if(existing.userId!==userId||existing.rootThreadId!==rootThreadId)
        throw new Conflict('模拟核心会话已绑定其他快照');
      await compareImportedRows(tx,expected);
      await confirmSource();
      return {rootSessionId,sessions:metadata.length,events:eventCount,duplicate:true};
    }
    for(const row of metadata){
      const id=sessionId(row.id);
      await tx.insert(sessions).values({id,userId,rootThreadId,depth:row.depth,
        parentSessionId:row.parentId?sessionId(row.parentId):null,agentName:'preview-mock',mode:'readonly',status:row.status});
      await tx.insert(sessionEvents).values(row.events.map<typeof sessionEvents.$inferInsert>(event=>({
        id:pseudonym('event',row.id,event.seq),sessionId:id,traceId:'mock:'+id,
        eventType:eventType(event.kind),payload:{seq:event.seq,kind:event.kind,state:event.state},
      })));
    }
    await confirmSource();
    return {rootSessionId,sessions:metadata.length,events:eventCount,duplicate:false};
  });
}

/** Retain source sequence on reads; import timestamps are not source chronology. */
export async function readMockCoreEvents<T extends PgQueryResultHKT>(
  database:PgDatabase<T>,who:Principal,sessionId:string,options:OptIn,
){
  const {userId}=scope(who,options);
  if(!uuid.test(sessionId))return [];
  const rows=await database.select({payload:sessionEvents.payload}).from(sessionEvents)
    .innerJoin(sessions,eq(sessions.id,sessionEvents.sessionId))
    .where(and(eq(sessions.id,sessionId),eq(sessions.userId,userId),
      eq(sessions.agentName,'preview-mock'),like(sessions.rootThreadId,'mock-core:%'))).limit(51);
  const projected=rows.map(({payload:{seq,kind,state}})=>({seq,kind,state})).sort((a,b)=>Number(a.seq)-Number(b.seq));
  if(projected.length>50||projected.some(({seq,kind,state},index)=>seq!==index+1||!validEvent(seq,kind,state)))
    throw new Conflict('模拟核心轨迹无效或越界');
  return projected;
}
