import {createHash} from 'node:crypto';
import type {Principal} from '../../../../../apps/server/test-dependencies.ts';
import type {SandboxProvider} from '../../../../../apps/server/test-dependencies.ts';

const deadlineError=()=>Error('模拟沙盒预检已失效');
// The database's identity grammar is wider than the portable sandbox label grammar.
// SHA-256 preserves case distinctions and avoids exposing tenant/actor identifiers.
const label=(role:'t'|'a',value:string)=>
  role+createHash('sha256').update(value,'utf16le').digest('hex').slice(0,62);

/** Exercises a temporary fixture, not a resource backing the durable rehearsal receipt. */
export async function checkMockSandbox(
  provider:SandboxProvider,who:Principal,leaseId:string,expiresAt:number,signal:AbortSignal,now:()=>number,
){
  if(provider.providerName!=='mock')throw Error('预检只允许 Mock 沙盒');
  const remaining=()=>{
    signal.throwIfAborted();
    const current=now(),ttlMs=expiresAt-current;
    if(!Number.isSafeInteger(current)||!Number.isSafeInteger(ttlMs)||ttlMs<=0)throw deadlineError();
    return ttlMs;
  };
  const sandbox=await provider.create({tenant:label('t',who.tenant),actor:label('a',who.actor),leaseId},
    {mode:'read-only',ttlMs:Math.min(remaining(),180_000)});
  try{
    const ttlMs=remaining();
    if(sandbox.mode!=='read-only')throw Error('模拟沙盒未确认只读');
    const result=await sandbox.exec({operation:'fixture-status',timeoutMs:Math.min(ttlMs,3000)});
    remaining();
    if(result.mockOnly!==true||result.exitCode!==0||result.stdout!=='synthetic status only'||result.stderr!=='')
      throw Error('模拟沙盒状态无效');
  }finally{
    await sandbox.destroy();
  }
  remaining();
}
