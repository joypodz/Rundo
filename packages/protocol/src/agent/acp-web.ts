import type {AcpSelectionV1} from './acp-selection.ts';

export type AcpSetting=NonNullable<AcpSelectionV1['model']>;
export type AcpPermission=NonNullable<AcpSelectionV1['permission']>;
export type AcpOption=Readonly<AcpSetting & {name:string;current:boolean}>;
export type AcpChoiceCatalog=Readonly<{
  models:readonly AcpOption[];
  efforts:readonly AcpOption[];
  effortModel?:AcpSetting;
  permissions?:readonly AcpPermission[];
  fast?:boolean;
}>;
export type WebAcpCatalog=Readonly<AcpChoiceCatalog & {catalogId:string;agentLabel:string;expiresAt:number}>;
export type WebAcpRequest=Readonly<{catalogId:string;model:AcpSetting;effort?:AcpSetting;permission?:AcpPermission;fast?:boolean}>;

/** Data-only projections for a short-lived menu and a durable approval.
 * Self-contained so the static chat and workbench can embed the same checks.
 * They confer no authority. Ticket ownership, expiry and consumption stay on the server. */
export function acpWebContract(){
  type RecordValue=Record<string,unknown>;
  const record=(v:unknown):v is RecordValue=>typeof v==='object'&&v!==null&&!Array.isArray(v);
  const id=(s:unknown):s is string=>typeof s==='string'&&s.length<=128&&
    /^[A-Za-z0-9_][A-Za-z0-9_.:@-]*(?:\/[A-Za-z0-9_][A-Za-z0-9_.:@-]*)*$/.test(s);
  const digest=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
  const caption=(s:unknown):s is string=>typeof s==='string'&&s.length>0&&s.length<=100&&s.trim()===s&&!/[\p{C}\p{Zl}\p{Zp}]/u.test(s);
  const pair=(v:unknown):v is AcpSetting & RecordValue=>record(v)&&id(v.configId)&&id(v.value);
  const exact=(v:object,allowed:string[])=>Object.keys(v).every(k=>allowed.includes(k));
  const ids=(p:AcpSetting)=>Object.freeze({configId:p.configId,value:p.value});
  const same=(a?:AcpSetting,b?:AcpSetting)=>!!a&&!!b&&a.configId===b.configId&&a.value===b.value;
  const knownPermission=(value:unknown):value is AcpPermission=>value==='ask'||value==='auto'||value==='full';
  function group(value:unknown):readonly AcpOption[]|undefined{
    if(!Array.isArray(value)||value.length>48)return;
    const rows:AcpOption[]=[],seen=new Set<string>();
    let current=0;
    for(const item of value as unknown[]){
      if(!record(item)||!pair(item)||!caption(item.name)||typeof item.current!=='boolean'||
        !exact(item,['configId','value','name','current'])||seen.has(item.value)||
        (rows.length&&item.configId!==rows[0]!.configId))return;
      seen.add(item.value);
      if(item.current)current++;
      rows.push(Object.freeze({...ids(item),name:item.name,current:item.current}));
    }
    if(rows.length&&current!==1)return;
    return Object.freeze(rows);
  }
  function catalog(raw:unknown):WebAcpCatalog|undefined{
    if(!record(raw)||!exact(raw,['catalogId','agentLabel','expiresAt','models','efforts','effortModel','permissions','fast']))return;
    const {catalogId,expiresAt,agentLabel,effortModel,permissions,fast}=raw;
    if(fast!==undefined&&typeof fast!=='boolean')return;
    if(permissions!==undefined&&(!Array.isArray(permissions)||permissions.length>3||
      !permissions.every(knownPermission)||new Set(permissions).size!==permissions.length))return;
    if(!digest(catalogId)||!caption(agentLabel)||typeof expiresAt!=='number'||!Number.isSafeInteger(expiresAt))return;
    const models=group(raw.models),efforts=group(raw.efforts);
    if(!models||!efforts)return;
    if(efforts.length){
      if(!pair(effortModel)||!exact(effortModel,['configId','value'])||efforts[0]!.configId===effortModel.configId||
        !models.some(m=>m.current&&same(m,effortModel)))return;
    }else if(effortModel!==undefined)return;
    return Object.freeze({catalogId,agentLabel,expiresAt,models,efforts,...(pair(effortModel)?{effortModel:ids(effortModel)}:{}),
      ...(permissions?{permissions:Object.freeze([...permissions])}:{}),...(fast===undefined?{}:{fast})});
  }
  function selection(value:unknown):AcpSelectionV1|undefined{
    if(!record(value)||value.v!==1||!digest(value.configurationRevision)||
      !exact(value,['v','configurationRevision','model','effort','permission','fast']))return;
    const {model,effort,permission,fast}=value;
    if(model===undefined&&effort===undefined&&fast===undefined&&knownPermission(permission))
      return {v:1,configurationRevision:value.configurationRevision,permission};
    if(!pair(model)||!exact(model,['configId','value'])||effort!==undefined&&
      (!pair(effort)||!exact(effort,['configId','value'])||effort.configId===model.configId))return;
    if(permission!==undefined&&(!knownPermission(permission)||model.configId==='mode'||effort?.configId==='mode'))return;
    if(fast!==undefined&&(typeof fast!=='boolean'||model.configId==='fast-mode'||effort?.configId==='fast-mode'))return;
    return {v:1,configurationRevision:value.configurationRevision,model:ids(model),...(effort?{effort:ids(effort)}:{}),
      ...(permission?{permission}:{}),...(fast===undefined?{}:{fast})};
  }
  return {catalog,selection,ids,same,id};
}
