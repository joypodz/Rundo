import type {JsonLineRpc} from '../transport/json-line-rpc.ts';

const record=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);

/**
 * Inspect a connection already supplied by the caller. This does not start a process, open a
 * session, authenticate to an Agent, or enable callbacks. Declared abilities are not permissions.
 */
export async function inspectAcpV1(rpc:JsonLineRpc){
  try{
    const reply=await rpc.invoke('initialize',{
      protocolVersion:1,
      clientInfo:{name:'rundo',version:'0.1.0'},
      clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false,auth:{terminal:false}},
    });
    if(!record(reply)||reply.protocolVersion!==1)throw Error('不受支持的 ACP 协议版本');
    if(reply.agentCapabilities!==undefined&&!record(reply.agentCapabilities))throw Error('ACP 能力声明格式无效');
    const caps=reply.agentCapabilities as Record<string,unknown>|undefined;
    const rawPrompt=caps?.promptCapabilities;
    if(rawPrompt!==undefined&&!record(rawPrompt))throw Error('ACP 输入能力声明格式无效');
    if(reply.authMethods!==undefined&&!Array.isArray(reply.authMethods))throw Error('ACP 认证列表格式无效');
    for(const [obj,keys] of [[caps,['loadSession']],[rawPrompt,['image','audio','embeddedContext']]] as const){
      for(const key of keys){
        if(record(obj)&&Object.hasOwn(obj,key)&&typeof obj[key]!=='boolean')throw Error('ACP 能力声明格式无效');
      }
    }
    const prompt=record(rawPrompt)?rawPrompt:undefined;
    return {
      protocolVersion:1 as const,
      declared:{loadSession:caps?.loadSession===true,image:prompt?.image===true,
        audio:prompt?.audio===true,embeddedContext:prompt?.embeddedContext===true},
      authenticationOffered:Array.isArray(reply.authMethods)&&reply.authMethods.length>0,
      executionEnabled:false as const,
    };
  }catch(error){
    rpc.close();
    throw error;
  }
}
