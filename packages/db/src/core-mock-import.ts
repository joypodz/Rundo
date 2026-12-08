import {createHmac} from 'node:crypto';
import {and,eq,like} from 'drizzle-orm';
import type {PgDatabase,PgQueryResultHKT} from 'drizzle-orm/pg-core';
import type {Principal} from '@rundo/protocol';
import {sessions,sessionEvents,users} from './core-schema.ts';
import {Conflict,type Ledger} from './index.ts';

type Snapshot=NonNullable<ReturnType<Ledger['mockCoreTreeSnapshot']>>;
const allowedStates=['queued','submitting','running','cancel_requested','succeeded','failed','cancelled'];
const approvals=['pending','approved','rejected','expired','withdrawn'];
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
/** Independent proof path: an immutable, scoped metadata snapshot, not runtime migration. */
export async function importMockCoreTree<T extends PgQueryResultHKT>(
  destination:PgDatabase<T>,source:Pick<Ledger,'mockCoreTreeSnapshot'>,
  who:Principal,rootId:string,options:OptIn,
){
  const {mac,pseudonym,userId}=scope(who,options);
  if(!uuid.test(rootId))throw Error('无效的 Mock 根任务标识');
  const snapshot=source.mockCoreTreeSnapshot(who,rootId);
  if(!snapshot)return undefined;
  const prior=new Map<string,number>();
  if(snapshot.length<1||snapshot.length>9)throw new Conflict('Mock 任务树越界');
  const metadata=snapshot.map((row,index)=>{
    const {id,parentId,depth,state,approval,events}=row;
    const validRoot=index===0&&id===rootId&&parentId===null&&depth===0;
    const validChild=index>0&&parentId!==null&&(depth===1||depth===2)&&prior.get(parentId)===depth-1;
    if(!uuid.test(id)||prior.has(id)||(!validRoot&&!validChild)||!allowedStates.includes(state)||
      (approval!==null&&!approvals.includes(approval))||events.length<1||events.length>50)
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
      return {rootSessionId,sessions:metadata.length,events:eventCount,duplicate:true};
    }
    for(const row of metadata){
      const id=sessionId(row.id);
      await tx.insert(sessions).values({id,userId,rootThreadId,depth:row.depth,
        parentSessionId:row.parentId?sessionId(row.parentId):null,agentName:'preview-mock',mode:'readonly',status:row.status});
      await tx.insert(sessionEvents).values(row.events.map<typeof sessionEvents.$inferInsert>(event=>({
        id:pseudonym('event',row.id,event.seq),sessionId:id,traceId:'mock:'+id,
        eventType:event.kind==='approval'?'approval':'semantic_step',payload:{seq:event.seq,kind:event.kind,state:event.state},
      })));
    }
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
