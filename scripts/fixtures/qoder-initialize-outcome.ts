import {JsonLineRpcRemoteError} from '../../packages/agent-drivers/src/transport/json-line-rpc.ts';

// Fixed evidence buckets; callers must not report raw subprocess data or messages.
export type QoderInitializeFailure='remote-rejected'|'subprocess-ended'|'no-stdout-before-deadline'|'stdout-without-reply'|'protocol-mismatch'|'protocol-unconfirmed';

export function classifyQoderInitializeFailure(error:unknown,flags:{exited:boolean;stdoutObserved:boolean}):QoderInitializeFailure{
  if(error instanceof JsonLineRpcRemoteError)return 'remote-rejected';
  if(error instanceof Error&&error.message==='模拟 RPC 等待超时')
    return flags.stdoutObserved?'stdout-without-reply':'no-stdout-before-deadline';
  if(error instanceof Error&&error.message==='不受支持的 ACP 协议版本')return 'protocol-mismatch';
  if(flags.exited)return 'subprocess-ended';
  return 'protocol-unconfirmed';
}
