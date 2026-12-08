import {deviceEventKinds} from '@rundo/protocol';
import {createHash} from 'node:crypto';
import type {Principal} from '@rundo/protocol';

export type TunnelScope=Readonly<{nodeId:string;leaseId:string}>;
export type TunnelCommand=Readonly<{seq:number;kind:'TASK_DISPATCH'|'TASK_STEER'|'TASK_CANCEL';taskId:string}>;
export type TunnelEvent=Readonly<{seq:number;kind:(typeof deviceEventKinds)[number];taskId:string}>;
export const tunnelSlug=(s:string)=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(s);
export const tunnelSecret=(s:string)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
export const tunnelDigest=(s:string)=>createHash('sha256').update(s).digest('hex');
export const tunnelFailure=()=>Error('设备租约或批次无法核对');
export const tunnelLeaseWindowMs=180_000;
export const tunnelValidSequence=(v:number)=>Number.isSafeInteger(v)&&v>0;
export const tunnelCommands=['TASK_DISPATCH','TASK_STEER','TASK_CANCEL'] as const;
export const tunnelEvents=deviceEventKinds;

export type TunnelLease=TunnelScope & Readonly<{valid():boolean|Promise<boolean>}>;
export type TunnelIntent=Readonly<{owner:Principal;requestId:string}>;
export type TunnelDeviceStatus=TunnelScope & Readonly<{expiresAt:number;lastSeen:number|null;observedAgeMs:number|null}>;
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
  append(scope:TunnelScope,kind:TunnelCommand['kind'],taskId:string,intent?:TunnelIntent):Result<number|undefined>;
}>;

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
