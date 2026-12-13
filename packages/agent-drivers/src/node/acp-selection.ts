import type {ActiveSession} from '@agentclientprotocol/sdk/experimental/v2/unstable';
import {codexMode,codexPermissions,type ComposerPermission} from '@rundo/core';
import {permittedAcpModelChoice,type AcpModelChoice} from '../acp/v2-choice.ts';
import {projectAcpV2ModelOptions} from '../acp/v2-options.ts';

type Setting=Readonly<{configId:string;value:string}>;
/** A reasoning preference is only meaningful for the particular model approved with it. */
export type ApprovedAcpSelection=Readonly<{model?:Setting;effort?:Setting;permission?:ComposerPermission;fast?:boolean}>;
type FirstPrompt=Parameters<ActiveSession['prompt']>[0];
type Gate=Readonly<{
  idempotencyKey:string;signal:AbortSignal;
  codexPermissions?:boolean;
  authorized():boolean;
  assertReady():Promise<void>;
  consumePrompt?():Promise<boolean>;
}>;
export class AcpSelectionUnconfirmed extends Error{
  constructor(){super('未确认此会话使用已批准的模型和推理设置，未发送提示。');}
}
const deny=()=>new AcpSelectionUnconfirmed();
/** Codex exposes speed independently from model reasoning on supporting
 * models. Only the exact, unambiguous on/off switch is understood here. */
function speedOption(raw:unknown){
  if(!Array.isArray(raw)||raw.length>16)return;
  const rows=raw.filter(r=>r?.configId==='fast-mode');
  const [row]=rows;
  if(rows.length!==1||row.category!=='speed')return;
  if(row.type==='boolean'&&typeof row.currentValue==='boolean')return {boolean:true,enabled:row.currentValue as boolean};
  if(row.type!=='select'||!['on','off'].includes(row.currentValue)||
    !Array.isArray(row.options)||row.options.length!==2||
    !row.options.some((x:{value?:string})=>x?.value==='on')||!row.options.some((x:{value?:string})=>x?.value==='off'))return;
  return {boolean:false,enabled:row.currentValue==='on'};
}
export function codexFastMode(raw:unknown){
  return speedOption(raw)?.enabled;
}
function choice(setting:Setting,category:AcpModelChoice['category']):AcpModelChoice{
  if(!setting||typeof setting.configId!=='string'||typeof setting.value!=='string')throw deny();
  return {category,configId:setting.configId,value:setting.value};
}

/** A separately approved supplement must not silently move to a different model mid-task. */
export function assertEffectiveAcpSelection(raw:unknown,selection:ApprovedAcpSelection){
  const catalog=projectAcpV2ModelOptions(raw,false);
  if(selection.permission&&codexPermissions(raw)?.current!==selection.permission)throw deny();
  if(selection.fast!==undefined&&codexFastMode(raw)!==selection.fast)throw deny();
  if(!selection.model&&(!selection.permission||selection.effort))throw deny();
  for(const wanted of [...(selection.model?[choice(selection.model,'model')]:[]),...(selection.effort?[choice(selection.effort,'thought_level')]:[])])
    if(permittedAcpModelChoice(catalog,wanted)?.currentValue!==wanted.value)throw deny();
}

/** For the first prompt on an exclusively owned, already admitted session. The caller
 * must supply the persisted, approved selection (not the latest UI preference).
 * No application-level retry, fallback model, or provider diagnostics are exposed. */
export async function promptWithApprovedAcpSelection(session:ActiveSession,selection:ApprovedAcpSelection|undefined,
  prompt:FirstPrompt,gate:Gate){
  const {idempotencyKey,signal}=gate;
  const checkGrant=()=>{
    signal.throwIfAborted();
    if(gate.authorized()!==true)throw Error('ACP 启动许可已失效，未发送提示。');
  };
  checkGrant();
  // Snapshot primitive IDs before the first await, not mutable caller-owned objects.
  if(selection&&!selection.model&&(!selection.permission||selection.effort))throw deny();
  const wanted:AcpModelChoice[]=selection===undefined?[]:[
    ...(selection.model?[choice(selection.model,'model')]:[]),
    ...(selection?.effort===undefined?[]:[choice(selection.effort,'thought_level')]),
  ];
  const rpc={cancellationSignal:signal,stopWaitingOnCancel:true};
  const permission=selection?.permission;
  const fast=selection?.fast;
  if(fast!==undefined&&(!selection?.model||gate.codexPermissions!==true))throw deny();
  if(permission!==undefined&&(gate.codexPermissions!==true||!codexPermissions(session.configOptions)?.allowed.includes(permission)))throw deny();
  function current(item:AcpModelChoice,raw:unknown){
    const option=permittedAcpModelChoice(projectAcpV2ModelOptions(raw,false),item);
    if(!option)throw deny();
    return option.currentValue;
  }
  function checkEffective(items:readonly AcpModelChoice[],raw:unknown){
    for(const item of items)if(current(item,raw)!==item.value)throw deny();
  }
  const applied:AcpModelChoice[]=[];
  for(const item of wanted){
    checkGrant();
    checkEffective(applied,session.configOptions);
    // A model change can replace the entire effort menu. Read the current
    // session each time, and never infer the requested option from its label.
    if(current(item,session.configOptions)!==item.value){
      let response;
      try{response=await session.setConfigOption({configId:item.configId,type:'id',value:item.value},rpc);}
      catch{checkGrant();throw deny();}
      checkGrant();
      checkEffective([...applied,item],response.configOptions);
    }
    applied.push(item);
  }
  if(fast!==undefined){
    checkGrant();
    checkEffective(wanted,session.configOptions);
    const reported=speedOption(session.configOptions);
    if(!reported)throw deny();
    const response=await session.setConfigOption(reported.boolean?{configId:'fast-mode',type:'boolean',value:fast}:
      {configId:'fast-mode',type:'id',value:fast?'on':'off'},rpc)
      .catch(()=>{checkGrant();throw deny();});
    checkGrant();checkEffective(wanted,response.configOptions);
    if(codexFastMode(response.configOptions)!==fast||codexFastMode(session.configOptions)!==fast)throw deny();
  }
  // Apply the exact preset even if the bridge initially reports this default.
  // It must acknowledge the model, effort and permission together.
  if(permission){
    checkGrant();
    checkEffective(wanted,session.configOptions);
    if(!codexPermissions(session.configOptions)?.allowed.includes(permission))throw deny();
    const response=await session.setConfigOption({configId:'mode',type:'id',value:codexMode(permission)},rpc)
      .catch(()=>{checkGrant();throw deny();});
    checkGrant();
    checkEffective(wanted,response.configOptions);
    if(codexPermissions(response.configOptions)?.current!==permission)throw deny();
    if(fast!==undefined&&codexFastMode(response.configOptions)!==fast)throw deny();
  }
  function verify(){
    checkGrant();
    checkEffective(wanted,session.configOptions);
    if(permission&&codexPermissions(session.configOptions)?.current!==permission)throw deny();
    if(fast!==undefined&&codexFastMode(session.configOptions)!==fast)throw deny();
  }
  // Filesystem checks and configuration RPCs both yield: recheck *both* grants and
  // the SDK's most recent full config snapshot immediately before the only prompt.
  await gate.assertReady();
  verify();
  if(gate.consumePrompt){
    // A durable ticket may be used once. A lost acknowledgement is not permission to retry.
    if(await gate.consumePrompt()!==true)throw deny();
    await gate.assertReady();
    verify();
  }
  return session.prompt(prompt,{...rpc,idempotencyKey});
}
