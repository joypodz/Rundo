import type { Principal, RemoteStatus } from '@rundo/protocol';

export interface DriverCapabilities {
  protocolVersion: 1;
  execution: 'local'|'hosted';
  recoveryLookup: boolean;
  cancellation: boolean;
  mockSteering?: true;
}
export interface StartRequest { runId:string; idempotencyKey:string; prompt:string }
export interface Driver {
  readonly capabilities: DriverCapabilities;
  start(request:StartRequest,principal?:Principal):Promise<{externalId:string}>;
  /** This method never starts work. Unknown is not permission to resubmit. */
  lookup?(idempotencyKey:string):Promise<{externalId:string}|undefined>;
  getStatus(externalId:string):Promise<RemoteStatus>;
  /** The same cancellation key may be delivered again after disconnect. */
  requestCancel?(externalId:string,idempotencyKey:string):Promise<void>;
  steerMock?(externalId:string,requestId:string,text:string):Promise<void>;
}
