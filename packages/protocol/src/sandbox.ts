/** Platform-neutral port; this declaration alone never authorizes an execution. */
export type SandboxProviderName='mock'|'docker'|'e2b';
export type SandboxScope=Readonly<{tenant:string;actor:string;leaseId:string}>;
export type SandboxCreateIntent=Readonly<{scope:SandboxScope;key:string;createdAt:number;expiresAt:number}>;
/** Must atomically and durably reserve each logical lease before sending a provider request. */
export interface SandboxCreateFence{
  reserve(intent:SandboxCreateIntent):boolean;
}

export type SandboxMode='read-only'|'writable';
export type SandboxState='active'|'paused'|'destroyed';
export type SandboxCreateOptions=Readonly<{mode:SandboxMode;ttlMs:number}>;
export type SandboxExecRequest=Readonly<{
  operation:string;
  /** A local decision reference, never a credential or provider endpoint. */
  approvalRef?:string;
  timeoutMs?:number;
}>;
export type SandboxExecResult=Readonly<{exitCode:number;stdout:string;stderr:string;mockOnly:boolean}>;
export type SandboxInstance=Readonly<{
  id:string;mode:SandboxMode;
  exec(request:SandboxExecRequest):Promise<SandboxExecResult>;
  writeFile(path:string,contents:Uint8Array):Promise<void>;
  readFile(path:string):Promise<Uint8Array>;
  pause():Promise<void>;
  destroy():Promise<void>;
}>;
export interface SandboxProvider{
  readonly providerName:SandboxProviderName;
  create(scope:SandboxScope,options:SandboxCreateOptions):Promise<SandboxInstance>;
  resume(scope:SandboxScope,id:string):Promise<SandboxInstance>;
}
