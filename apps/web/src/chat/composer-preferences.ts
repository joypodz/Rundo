import type {acpWebContract,AcpSetting} from '@rundo/protocol/acp-web';

export type ComposerProfile=Readonly<{
  agent?:Readonly<{id:string;revision:string}>;
  model?:AcpSetting;
  effort?:AcpSetting;
  fast?:boolean;
}>;

export type ComposerPreferences=Readonly<{
  v:1;main:ComposerProfile;worker?:ComposerProfile;chat?:string;mode:'ask'|'auto';
}>;

/** A cache entry can suggest stable IDs only. In particular, no task, text,
 * caption, catalogue ticket, access grant or alternate endpoint can survive
 * this projection. The runtime revalidates the display and the wire IDs. */
export function readComposerPreferences(raw:unknown,contract:ReturnType<typeof acpWebContract>):ComposerPreferences|undefined{
  const record=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
  const exact=(v:object,keys:string[])=>Object.keys(v).every(k=>keys.includes(k));
  const option=(v:unknown):v is AcpSetting=>record(v)&&exact(v,['configId','value'])&&contract.id(v.configId)&&contract.id(v.value);
  function profile(v:unknown):ComposerProfile|undefined{
    if(!record(v)||!exact(v,['agent','model','effort','fast']))return;
    const {agent,model,effort,fast}=v;
    if(agent!==undefined&&(!record(agent)||!exact(agent,['id','revision'])||
      typeof agent.id!=='string'||!/^[a-z][a-z0-9-]{0,31}$/.test(agent.id)||
      typeof agent.revision!=='string'||!/^[a-f0-9]{64}$/.test(agent.revision)))return;
    if(model!==undefined&&!option(model)||effort!==undefined&&(!model||!option(effort)||
      effort.value==='persistent'||effort.configId===model.configId)||fast!==undefined&&(!model||typeof fast!=='boolean'))return;
    return Object.freeze({...(agent?{agent:{id:agent.id as string,revision:agent.revision as string}}:{}),
      ...(model?{model:contract.ids(model)}:{}),...(effort?{effort:contract.ids(effort)}:{}),
      ...(fast===undefined?{}:{fast})});
  }
  if(!record(raw)||raw.v!==1||!exact(raw,['v','main','worker','mode','chat'])||raw.mode!=='ask'&&raw.mode!=='auto')return;
  const main=profile(raw.main),worker=profile(raw.worker),chat=raw.chat;
  if(chat!==undefined&&(typeof chat!=='string'||chat.length>96||chat.includes('cloud')||
    !/^[a-z0-9][a-z0-9._-]{0,47}:[a-z0-9][a-z0-9._-]{0,47}$/.test(chat)))return;
  if(!main||raw.worker!==undefined&&!worker)return;
  return Object.freeze({v:1,main,...(worker?{worker}:{}),...(chat?{chat}:{}),mode:raw.mode==='auto'?'auto':'ask'});
}
