import type {Driver} from '@rundo/agent-drivers';
import type {Inbound,Principal} from '@rundo/protocol';
import type {SandboxProvider} from '@rundo/protocol/sandbox';
export type {StateBus,StateBusChannel,StateBusEvent,StateLease} from '@rundo/core';

export const RundoPluginApiVersion=1 as const;
export interface ChannelProvider {
  /** Host must validate the envelope and authorize the principal before creating a task. */
  receive(request:Request):Promise<Readonly<{principal:Principal;event:Inbound}>|undefined>;
}
export interface AuthProvider {
  authenticate(request:Request):Promise<Principal|undefined>;
}
export type PluginSandboxProvider=Pick<SandboxProvider,'create'|'resume'>;
export type PluginContributions={
  driver:Driver;channel:ChannelProvider;sandbox:PluginSandboxProvider;auth:AuthProvider;
};
export interface RundoPluginContext {
  readonly apiVersion:typeof RundoPluginApiVersion;
  readonly pluginId:string;
  registerDriver(name:string,driver:Driver):void;
  registerChannel(name:string,channel:ChannelProvider):void;
  registerSandboxProvider(name:string,provider:PluginSandboxProvider):void;
  registerAuthProvider(name:string,provider:AuthProvider):void;
}
export interface RundoPlugin {
  readonly apiVersion:typeof RundoPluginApiVersion;
  readonly id:string;
  setup(context:RundoPluginContext):void|Promise<void>;
}
export type PluginRegistration=Readonly<{pluginId:string;kind:keyof PluginContributions;name:string;id:string}>;
export interface RundoPluginRegistry {
  list():readonly PluginRegistration[];
  get<K extends keyof PluginContributions>(kind:K,id:string):PluginContributions[K]|undefined;
}
export type PluginModule=Readonly<{id:string;plugin:unknown}>;

const namePattern=/^[a-z][a-z0-9-]{0,47}$/;
export const isPluginName=(value:unknown):value is string=>typeof value==='string'&&namePattern.test(value);
export const invalidPlugin=()=>Error('扩展加载或注册失败');
const object=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==='object';
const methods={
  driver:['start','getStatus'],channel:['receive'],sandbox:['create','resume'],auth:['authenticate'],
} as const;
type Kind=keyof PluginContributions;
function providerIsValid(kind:Kind,value:unknown){
  if(!object(value)||!methods[kind].every(method=>typeof value[method]==='function'))return false;
  if(kind!=='driver')return true;
  const capabilities=value.capabilities;
  return object(capabilities)&&capabilities.protocolVersion===1&&
    (capabilities.execution==='local'||capabilities.execution==='hosted')&&
    typeof capabilities.recoveryLookup==='boolean'&&typeof capabilities.cancellation==='boolean'&&
    (!capabilities.recoveryLookup||typeof value.lookup==='function')&&
    (!capabilities.cancellation||typeof value.requestCancel==='function');
}

export async function registerRundoPlugins(modules:readonly PluginModule[]):Promise<RundoPluginRegistry>{
  if(modules.length>32)throw invalidPlugin();
  const defined=new Set<string>();
  const registrations:PluginRegistration[]=[];
  const providers=new Map<string,PluginContributions[Kind]>();
  for(const {id,plugin} of modules){
    if(!isPluginName(id)||defined.has(id)||!object(plugin)||plugin.id!==id||
       plugin.apiVersion!==RundoPluginApiVersion||typeof plugin.setup!=='function')throw invalidPlugin();
    defined.add(id);
    let open=true,invalid=false,count=0;
    const register=<K extends Kind>(kind:K,name:string,provider:PluginContributions[K])=>{
      const scoped=id+':'+name,key=kind+'/'+scoped;
      // Catching a rejected registration cannot convert a partial plugin into a valid plugin.
      if(!open||!isPluginName(name)||count>=32||providers.has(key)||!providerIsValid(kind,provider)){
        invalid=true;throw invalidPlugin();
      }
      count++;
      providers.set(key,provider);
      registrations.push(Object.freeze({pluginId:id,kind,name,id:scoped}));
    };
    const context:RundoPluginContext=Object.freeze({
      apiVersion:RundoPluginApiVersion,pluginId:id,
      registerDriver:(name:string,driver:Driver)=>register('driver',name,driver),
      registerChannel:(name:string,channel:ChannelProvider)=>register('channel',name,channel),
      registerSandboxProvider:(name:string,provider:PluginSandboxProvider)=>register('sandbox',name,provider),
      registerAuthProvider:(name:string,provider:AuthProvider)=>register('auth',name,provider),
    });
    try{await plugin.setup(context);if(invalid)throw invalidPlugin();}
    catch{throw invalidPlugin();}
    finally{open=false;}
  }
  const visible=Object.freeze(registrations);
  return Object.freeze({
    list:()=>visible,
    get<K extends Kind>(kind:K,id:string){
      return providers.get(kind+'/'+id) as PluginContributions[K]|undefined;
    },
  });
}
/** A Web IM contribution has no access to provider APIs or runtime credentials. */
export type {WebExtensionV1} from '@rundo/protocol';
