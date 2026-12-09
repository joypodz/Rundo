import {JsonLineRpcRemoteError,type JsonLineRpc} from '../../../packages/agent-drivers/src/transport/json-line-rpc.ts';

const allowed=new Set(['account','requiresOpenaiAuth','userId','workspaceRouting']);
class SealedAccountError extends Error{
  constructor(category:'invalid-shape'|'unexpected-field'|'identity-present'|'transport') {
    super('封闭 Codex 账户状态未通过校验：'+category);
  }
}

export type SealedAccountProof=Readonly<{
  accountStatus:'signed-out';requiresOpenaiAuth:boolean;refreshed:false;executionEnabled:false;
}>;

/** Diagnostic contract exercised on synthetic wire only, never on a user connection. */
export async function inspectSealedCodexSignedOut(rpc:JsonLineRpc):Promise<SealedAccountProof>{
  try{
    const reply=await rpc.invoke('account/read',{refreshToken:false},2500);
    if(!reply||typeof reply!=='object'||Array.isArray(reply))throw new SealedAccountError('invalid-shape');
    const value=reply as Record<string,unknown>;
    if(Object.keys(value).some(key=>!allowed.has(key)))throw new SealedAccountError('unexpected-field');
    if(!Object.hasOwn(value,'account')||typeof value.requiresOpenaiAuth!=='boolean')throw new SealedAccountError('invalid-shape');
    if(value.account!==null||(value.userId!==undefined&&value.userId!==null)||
      (value.workspaceRouting!==undefined&&value.workspaceRouting!==null))throw new SealedAccountError('identity-present');
    return {accountStatus:'signed-out',requiresOpenaiAuth:value.requiresOpenaiAuth,refreshed:false,executionEnabled:false};
  }catch(error){
    rpc.close();
    if(error instanceof JsonLineRpcRemoteError&&error.code===-32601)throw Error('封闭 Codex 不支持只读账户状态');
    throw error instanceof SealedAccountError?error:new SealedAccountError('transport');
  }
}
