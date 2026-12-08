import type {Principal,RemoteStatus} from '@rundo/protocol';
import type {Task} from './index.ts';

type Result<T>=T|Promise<T>;
export const recoveryWatchdog={failures:4,cooldownMs:120_000,claimMs:15_000} as const;

/** The runtime may use a synchronous local ledger or a future asynchronous storage adapter. */
export interface ExecutionRepository {
  get(who:Principal,id:string):Result<Task|undefined>;
  expireApproval(who:Principal,id:string):Result<boolean>;
  begin(who:Principal,id:string):Result<boolean>;
  attach(who:Principal,id:string,externalId:string):Result<void>;
  claimRecoveryProbe(who:Principal,id:string):Result<boolean>;
  deferRecovery(who:Principal,id:string):Result<void>;
  clearRecovery(who:Principal,id:string):Result<void>;
  finish(who:Principal,id:string,externalId:string,status:Exclude<RemoteStatus,{state:'running'}>):Result<void>;
  flagCancel(who:Principal,id:string):Result<Task|undefined>;
  claimMockSteer(who:Principal,id:string):Result<{id:string;instruction:string;executionId?:string}|undefined>;
  settleMockSteer(who:Principal,taskId:string,id:string,state:'acknowledged'|'review',executionId?:string):Result<void>;
}
