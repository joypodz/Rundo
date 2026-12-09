import type {JsonLineRpc} from '../transport/json-line-rpc.ts';

const record=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object'&&!Array.isArray(value);

export type AcpNegotiation=Readonly<{
  wireVersion:1|2;
  sessionDeclaration:'declared'|'not-declared'|'legacy';
  authenticationAdvertised:boolean;
  authenticationVerified:false;
  executionEnabled:false;
}>;

/** Probe streams owned by the caller. Never launches an agent, authenticates, or opens a session. */
export async function probeAcpNegotiation(rpc:JsonLineRpc):Promise<AcpNegotiation>{
  try{
    const reply=await rpc.invoke('initialize',{
      protocolVersion:2,capabilities:{},info:{name:'rundo',title:'Rundo',version:'0.1.0'},
    });
    if(!record(reply))throw Error('ACP 握手声明无效');
    const wireVersion=reply.protocolVersion;
    if(wireVersion!==1&&wireVersion!==2)throw Error('不支持的 ACP 握手版本');
    if(reply.authMethods!==undefined&&(!Array.isArray(reply.authMethods)||reply.authMethods.length>16))
      throw Error('ACP 认证声明无效');
    let sessionDeclaration:AcpNegotiation['sessionDeclaration']='legacy';
    if(wireVersion===2){
      const caps=reply.capabilities,info=reply.info;
      if(!record(caps)||!record(info)||typeof info.name!=='string'||!info.name||
        typeof info.version!=='string'||!info.version||(caps.session!==undefined&&!record(caps.session)))
        throw Error('ACP v2 握手声明无效');
      sessionDeclaration=record(caps.session)?'declared':'not-declared';
    }else if(reply.agentCapabilities!==undefined&&!record(reply.agentCapabilities)){
      throw Error('ACP v1 握手声明无效');
    }
    return {wireVersion,sessionDeclaration,authenticationAdvertised:
      Array.isArray(reply.authMethods)&&reply.authMethods.length>0,authenticationVerified:false,executionEnabled:false};
  }catch(error){
    rpc.close();throw error;
  }
}
