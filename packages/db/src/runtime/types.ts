import type {Inbound,RunState} from '@rundo/protocol';

export interface Approval {
  id:string;action:'start';actionDigest:string;expiresAt:number;
  state:'pending'|'approved'|'rejected'|'expired'|'withdrawn';
}

export interface Task {
  id:string;tenant:string;actor:string;channel:Inbound['channel'];installation:string;thread:string;
  text:string;driverId:string;state:RunState;externalId:string|null;cancelPending:number;summary:string|null;approval?:Approval;
}

export type RuntimeExternalSources=Partial<Record<import('@rundo/core').OriginChannel,string>>;
