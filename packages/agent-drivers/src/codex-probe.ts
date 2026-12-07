import type {JsonLineRpc} from './json-line-rpc.ts';

/** Handshake only; the caller owns and supplies the Codex App Server transport. */
export async function inspectCodexHandshake(rpc:JsonLineRpc){
  try{
    const result=await rpc.invoke('initialize',{
      clientInfo:{name:'rundo',title:'Rundo',version:'0.1.0'},
      capabilities:{experimentalApi:false,requestAttestation:false},
    });
    if(!result||typeof result!=='object'||!('platformFamily' in result)||!('platformOs' in result)||
      typeof result.platformFamily!=='string'||typeof result.platformOs!=='string'||!('userAgent' in result)||
      typeof result.userAgent!=='string'||!result.userAgent)
      throw Error('Codex App Server 初始化响应格式无效');
    await rpc.notify('initialized',{});
    return {initialized:true as const,executionEnabled:false as const};
  }catch(error){
    rpc.close();throw error;
  }
}
