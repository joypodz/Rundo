import {createHash} from 'node:crypto';
import type {Principal} from '@rundo/protocol';

export type TunnelScope=Readonly<{nodeId:string;leaseId:string}>;
export type TunnelCommand=Readonly<{seq:number;kind:'TASK_DISPATCH'|'TASK_STEER'|'TASK_CANCEL';taskId:string}>;
export type TunnelEvent=Readonly<{seq:number;kind:'accepted'|'refused'|'finished';taskId:string}>;
export const tunnelSlug=(s:string)=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(s);
export const tunnelSecret=(s:string)=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
export const tunnelDigest=(s:string)=>createHash('sha256').update(s).digest('hex');
export const tunnelFailure=()=>Error('设备租约或批次无法核对');
export const tunnelLeaseWindowMs=180_000;
export const tunnelValidSequence=(v:number)=>Number.isSafeInteger(v)&&v>0;
export const tunnelCommands=['TASK_DISPATCH','TASK_STEER','TASK_CANCEL'] as const;
export const tunnelEvents=['accepted','refused','finished'] as const;

export type TunnelLease=TunnelScope & Readonly<{valid():boolean|Promise<boolean>}>;
export type TunnelIntent=Readonly<{owner:Principal;requestId:string}>;
export type TunnelDeviceStatus=TunnelScope & Readonly<{expiresAt:number;lastSeen:number|null;observedAgeMs:number|null}>;
type Result<T>=T|Promise<T>;
export type TunnelStore=Readonly<{
  authenticate(header:string):Result<TunnelLease|undefined>;
  after(scope:TunnelScope,after:number):Result<TunnelCommand[]|undefined>;
  accept(scope:TunnelScope,events:readonly TunnelEvent[]):Result<number|undefined>;
  grant(scope:TunnelScope,token:string,owner?:Principal):Result<number>;
  revoke(scope:TunnelScope,owner?:Principal):Result<boolean>;
  ownerStatus(owner:Principal):Result<TunnelDeviceStatus[]>;
  append(scope:TunnelScope,kind:TunnelCommand['kind'],taskId:string,intent?:TunnelIntent):Result<number|undefined>;
}>;
