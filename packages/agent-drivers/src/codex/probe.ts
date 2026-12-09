import {JsonLineRpcRemoteError,type JsonLineRpc} from '../transport/json-line-rpc.ts';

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

const pageSize=12,maxPages=8;
const shape=(value:unknown):value is Record<string,unknown>=>typeof value==='object'&&value!==null&&!Array.isArray(value);
const modelKey=(value:unknown):value is string=>typeof value==='string'&&value.length<=128&&
  /^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)*$/.test(value);
const effortKey=(value:unknown):value is string=>typeof value==='string'&&/^[a-z][a-z0-9_-]{0,31}$/.test(value);
const validLabel=(value:unknown):value is string=>typeof value==='string'&&value.length<=100&&
  value.trim()===value&&value!==''&&!/[\p{C}\p{Zl}\p{Zp}]/u.test(value);
const validCursor=(value:unknown):value is string=>typeof value==='string'&&/^[!-~]{1,256}$/.test(value);

type ModelOption={
  id:string;model:string;displayName:string;isDefault:boolean;
  reasoningEfforts:string[];defaultReasoningEffort:string|null;
};

function readModel(value:unknown):ModelOption|undefined{
  if(!shape(value)||typeof value.hidden!=='boolean')throw Error('Codex 模型目录格式无效');
  if(value.hidden)return undefined;
  if(!modelKey(value.id)||!modelKey(value.model)||!validLabel(value.displayName)||
    typeof value.isDefault!=='boolean'||!Array.isArray(value.supportedReasoningEfforts)||
    value.supportedReasoningEfforts.length>12||!effortKey(value.defaultReasoningEffort))
    throw Error('Codex 模型元数据无效');
  const reasoningEfforts=value.supportedReasoningEfforts.map(entry=>{
    if(!shape(entry)||!effortKey(entry.reasoningEffort))throw Error('Codex 推理档位无效');
    return entry.reasoningEffort;
  });
  if(new Set(reasoningEfforts).size!==reasoningEfforts.length||
    (reasoningEfforts.length&&!reasoningEfforts.includes(value.defaultReasoningEffort)))
    throw Error('Codex 推理档位的声明与默认值不一致');
  // A default name isn't a selectable option when the provider published no supported efforts.
  return {id:value.id,model:value.model,displayName:value.displayName,isDefault:value.isDefault,
    reasoningEfforts,defaultReasoningEffort:reasoningEfforts.length?value.defaultReasoningEffort:null};
}

/** Metadata for this initialized connection only. No thread, provider override, or model invocation. */
export async function inspectCodexModelCatalog(rpc:JsonLineRpc){
  const models=new Map<string,ModelOption>(),cursors=new Set<string>();
  let cursor:string|undefined;
  const result=(status:'available'|'empty'|'unsupported')=>({source:'codex-app-server' as const,
    status,executionEnabled:false as const,models:[...models.values()]});
  try{
    for(let page=0;page<maxPages;page++){
      let reply:unknown;
      try{reply=await rpc.invoke('model/list',{limit:pageSize,includeHidden:false,...(cursor===undefined?{}:{cursor})},2500);}
      catch(error){
        if(page===0&&error instanceof JsonLineRpcRemoteError&&error.code===-32601)return result('unsupported');
        throw error;
      }
      if(!shape(reply)||!Array.isArray(reply.data)||reply.data.length>pageSize||
        (reply.nextCursor!==null&&!validCursor(reply.nextCursor)))
        throw Error('Codex 模型目录分页无效');
      for(const row of reply.data){
        const model=readModel(row);
        if(!model)continue;
        const prior=models.get(model.id);
        if(prior&&JSON.stringify(prior)!==JSON.stringify(model))throw Error('Codex 模型目录有冲突');
        if(!prior)models.set(model.id,model);
      }
      if(reply.nextCursor===null){
        if([...models.values()].filter(model=>model.isDefault).length>1)throw Error('Codex 目录有多个默认模型');
        return result(models.size?'available':'empty');
      }
      if(cursors.has(reply.nextCursor))throw Error('Codex 模型目录游标重复');
      cursors.add(reply.nextCursor);cursor=reply.nextCursor;
    }
    throw Error('Codex 模型目录超过分页上限');
  }catch(error){rpc.close();throw error;}
}
