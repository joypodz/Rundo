import type {LocalModelChat} from '../gateway/model-chat.ts';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {loadLocalRuntimeConfig} from '@rundo/protocol/runtime-config-file';
import {parseRuntimeEnvironment} from '@rundo/protocol/runtime-environment';
import {inspectPluginInventory} from './plugin-inventory.ts';
import {startHostedPluginRuntime} from './hosted-plugin.ts';
import {inspectPrivateRuntimeDb,startLocalRuntime} from './local.ts';
import {enrollLocalRuntime} from './local-enrollment.ts';
import {LocalStartupFailure,reportStartup,startupStep} from './startup-error.ts';
import {readConfig} from './config-file.ts';
import {createLocalAcceptanceGrant,type createDevBrowserAccess} from '../security/local-acceptance.ts';
import {applyRuntimeEnvironment} from './environment-overlay.ts';

function termination(){
  const stop=Promise.withResolvers<void>();
  process.once('SIGINT',stop.resolve);
  process.once('SIGTERM',stop.resolve);
  return {wait:stop.promise,release(){
    process.off('SIGINT',stop.resolve);
    process.off('SIGTERM',stop.resolve);
  }};
}

export async function readWebStartup(path?:string){
  const {env,environment}=await startupStep('ENVIRONMENT',async()=>{
    const {env}=await loadLocalRuntimeConfig();
    return {env,environment:parseRuntimeEnvironment(env)};
  });
  if(environment.redisUrl!==undefined||env.RUNDO_STATEBUS_NAMESPACE!==undefined)
    throw new LocalStartupFailure('REDIS_LOCAL');
  const file=path??join(environment.home??env.RUNDO_DAEMON_DIR??join(homedir(),'.rundo'),'server.json');
  const config=applyRuntimeEnvironment(await readConfig(file),environment);
  return {config,env,environment};
}

export async function startRegisteredDev(browser:ReturnType<typeof createDevBrowserAccess>,port?:number,modelChat?:LocalModelChat){
  const {config,environment,env}=await readWebStartup();
  return startLocalRuntime({...config,...(port===undefined?{}:{port}),...(modelChat?{modelChat}:{})},
    await startupStep('PLUGINS',()=>inspectPluginInventory(env)),environment.dbUrl,undefined,browser);
}

/** Read only the registered setup and SQLite metadata. No Agent probe or listener. */
export async function diagnoseLocalWeb(){
  try{
    const {config,environment}=await readWebStartup();
    const enrolled=await enrollLocalRuntime(config,'sqlite');
    try{
      if(!enrolled.localExecutionAvailable(enrolled.owner))throw new LocalStartupFailure('AGENT_PATH');
      await inspectPrivateRuntimeDb(enrolled.directory,environment.dbUrl);
      console.log('本机自检通过：配置、令牌、工作区、Agent 可执行文件和 SQLite 路径有效。未启动 Agent，未检查登录或端口。');
    }finally{enrolled.close();}
  }catch(error){reportStartup('本机自检失败',error);}
}

export async function runLocalWebCommand(command:
  {kind:'registered';path?:string;chat?:boolean}|{kind:'plugin';path:string}){
  const stop=termination();
  try{
    const {config,env,environment}=await readWebStartup(command.path);
    const handle=command.kind==='plugin'?await startHostedPluginRuntime(config,environment.dbUrl,env):
      await startLocalRuntime(config,await startupStep('PLUGINS',()=>inspectPluginInventory(env)),environment.dbUrl);
    try{
      // Report only loopback URLs. The credential and registered paths never leave the host.
      const chat=command.kind==='registered'&&command.chat?{chat:handle.url+'/chat'}:{};
      console.log(JSON.stringify({ready:true,url:handle.url,...chat}));
      await stop.wait;
    }finally{await handle.close();}
  }catch(error){reportStartup('未能启动本机生产运行端',error);}
  finally{stop.release();}
}

/** Disposable acceptance deliberately skips all normal deployment config, plugins and external storage. */
export async function runLocalAcceptance(path:string){
  const stop=termination();
  try{
    const grant=createLocalAcceptanceGrant();
    const handle=await startLocalRuntime(await readConfig(path),undefined,undefined,grant.redeem);
    try{
      const chat=handle.url+'/chat#rundo-try='+grant.code;
      if(process.stdout.isTTY)console.log('打开临时 Codex 验收链接（一次有效，5 分钟内、仅限本机）：\n'+chat);
      else console.log(JSON.stringify({ready:true,chat,expiresInSeconds:300}));
      await stop.wait;
    }finally{await handle.close();}
  }catch(error){reportStartup('无法启动临时 Codex 验收',error);}
  finally{stop.release();}
}
