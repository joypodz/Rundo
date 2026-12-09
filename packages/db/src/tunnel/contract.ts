import {deviceEventKinds,deviceTunnelCommandKinds} from '@rundo/protocol';
import {createHash} from 'node:crypto';
import type {Principal} from '@rundo/protocol';

export type TunnelScope=Readonly<{nodeId:string;leaseId:string}>;
export type TunnelCommand=Readonly<{seq:number;kind:(typeof deviceTunnelCommandKinds)[number];taskId:string}>;
export type TunnelEvent=Readonly<{seq:number;kind:(typeof deviceEventKinds)[number];taskId:string}>;
export const tunnelSlug=(s:string)=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(s);
export const tunnelSecret=(s:string)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
export const tunnelDigest=(s:string)=>createHash('sha256').update(s).digest('hex');
export const tunnelFailure=()=>Error('设备租约或批次无法核对');
export const tunnelLeaseWindowMs=180_000;
export const tunnelValidSequence=(v:number)=>Number.isSafeInteger(v)&&v>0;
export const tunnelCommands=deviceTunnelCommandKinds;
export const tunnelEvents=deviceEventKinds;

export type TunnelLease=TunnelScope & Readonly<{valid():boolean|Promise<boolean>}>;
export type TunnelIntent=Readonly<{owner:Principal;requestId:string}>;
export const readinessTicketMs=6_000,readinessFreshMs=15_000;
export const readinessTicket=(value:string)=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
export const readinessTasks=(ids:readonly string[])=>Array.isArray(ids)&&ids.length<=32&&new Set(ids).size===ids.length&&
  ids.every(id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id));
export type ReadinessRow={observed_at:string|number|null;task_ids:string|null};
export type TunnelDeviceReadiness=Readonly<{state:'ready'|'not_ready'|'stale';count:number}>;
export type TunnelDeviceStatus=TunnelScope & Readonly<{expiresAt:number;lastSeen:number|null;observedAgeMs:number|null;readiness?:TunnelDeviceReadiness}>;
export type TunnelTaskMetadata=Readonly<{lastReceipt:'accepted'|'refused'|null;lastReportedState:'running'|'succeeded'|'failed'|'cancelled'|null;lastSeen:number|null}>;
type Result<T>=T|Promise<T>;
export type TunnelStore=Readonly<{
  authenticate(header:string):Result<TunnelLease|undefined>;
  after(scope:TunnelScope,after:number):Result<TunnelCommand[]|undefined>;
  accept(scope:TunnelScope,events:readonly TunnelEvent[]):Result<number|undefined>;
  grant(scope:TunnelScope,token:string,owner?:Principal):Result<number>;
  revoke(scope:TunnelScope,owner?:Principal):Result<boolean>;
  ownerTaskStatus(owner:Principal,scope:TunnelScope,taskId:string):Result<TunnelTaskMetadata|undefined>;
  ownerStatus(owner:Principal):Result<TunnelDeviceStatus[]>;
  issueReadiness(scope:TunnelScope,challenge:string):Result<boolean>;
  attestReadiness(scope:TunnelScope,challenge:string,taskIds:readonly string[]):Result<boolean>;
  ownerReadiness(owner:Principal,scope:TunnelScope,taskId:string):Result<'ready'|'not_ready'|'unknown'|undefined>;
  append(scope:TunnelScope,kind:TunnelCommand['kind'],taskId:string,intent?:TunnelIntent):Result<number|undefined>;
}>;

export const readinessMigration=`CREATE TABLE IF NOT EXISTS tunnel_readiness(
  node text NOT NULL,lease text NOT NULL,ticket_hash text,ticket_until bigint,
  observed_at bigint,task_ids text,PRIMARY KEY(node,lease)
);`;

export function readReadiness(row:ReadinessRow|undefined,now:number){
  if(!row||row.observed_at===null||typeof row.task_ids!=='string'||row.task_ids.length>1300)return undefined;
  const age=now-Number(row.observed_at);
  if(!Number.isSafeInteger(age)||age<0)return undefined;
  if(age>=readinessFreshMs)return {state:'stale' as const,taskIds:[] as string[]};
  try{
    const ids=JSON.parse(row.task_ids) as string[];
    if(!readinessTasks(ids))return undefined;
    return {state:ids.length?'ready' as const:'not_ready' as const,taskIds:ids};
  }catch{return undefined;}
}

export function deviceReadiness(row:ReadinessRow|undefined,now:number):{readiness?:TunnelDeviceReadiness}{
  const result=readReadiness(row,now);
  return result?{readiness:{state:result.state,count:result.taskIds.length}}:{};
}

export function taskReadiness(row:ReadinessRow|undefined,now:number,taskId:string){
  const result=readReadiness(row,now);
  return !result||result.state==='stale'?'unknown' as const:result.taskIds.includes(taskId)?'ready' as const:'not_ready' as const;
}

export function summarizeTunnelTask(kinds:readonly string[]):Omit<TunnelTaskMetadata,'lastSeen'>{
  let lastReceipt:TunnelTaskMetadata['lastReceipt']=null,lastReportedState:TunnelTaskMetadata['lastReportedState']=null;
  for(const kind of kinds){
    if(kind==='accepted'||kind==='refused')lastReceipt=kind;
    // An older/restarted reporter cannot replace a terminal observation; legacy 'finished' conveyed no outcome.
    if(lastReportedState!==null&&lastReportedState!=='running')continue;
    if(kind==='running'||kind==='succeeded'||kind==='failed'||kind==='cancelled')lastReportedState=kind;
  }
  return {lastReceipt,lastReportedState};
}
