import type {ActiveSession} from '@agentclientprotocol/sdk/experimental/v2/unstable';
import {permittedAcpModelChoice,type AcpModelChoice} from '../acp/v2-choice.ts';
import {projectAcpV2ModelOptions} from '../acp/v2-options.ts';

type Setting=Readonly<{configId:string;value:string}>;
/** A reasoning preference is only meaningful for the particular model approved with it. */
export type ApprovedAcpSelection=Readonly<{model:Setting;effort?:Setting}>;
type FirstPrompt=Parameters<ActiveSession['prompt']>[0];
type Gate=Readonly<{
  idempotencyKey:string;signal:AbortSignal;
  authorized():boolean;
  assertReady():Promise<void>;
  consumePrompt?():Promise<boolean>;
}>;
export class AcpSelectionUnconfirmed extends Error{
  constructor(){super('未确认此会话使用已批准的模型和推理设置，未发送提示。');}
}
const deny=()=>new AcpSelectionUnconfirmed();
function choice(setting:Setting,category:AcpModelChoice['category']):AcpModelChoice{
  if(!setting||typeof setting.configId!=='string'||typeof setting.value!=='string')throw deny();
  return {category,configId:setting.configId,value:setting.value};
}

/** A separately approved supplement must not silently move to a different model mid-task. */
export function assertEffectiveAcpSelection(raw:unknown,selection:ApprovedAcpSelection){
  const catalog=projectAcpV2ModelOptions(raw,false);
  for(const wanted of [choice(selection.model,'model'),...(selection.effort?[choice(selection.effort,'thought_level')]:[])])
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
  const wanted:AcpModelChoice[]=selection===undefined?[]:[
    choice(selection?.model,'model'),
    ...(selection?.effort===undefined?[]:[choice(selection.effort,'thought_level')]),
  ];
  const rpc={cancellationSignal:signal,stopWaitingOnCancel:true};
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
  // Filesystem checks and configuration RPCs both yield: recheck *both* grants and
  // the SDK's most recent full config snapshot immediately before the only prompt.
  await gate.assertReady();
  checkGrant();
  checkEffective(wanted,session.configOptions);
  if(gate.consumePrompt){
    // A durable ticket may be used once. A lost acknowledgement is not permission to retry.
    if(await gate.consumePrompt()!==true)throw deny();
    await gate.assertReady();
    checkGrant();
    checkEffective(wanted,session.configOptions);
  }
  return session.prompt(prompt,{...rpc,idempotencyKey});
}
