import {homedir} from 'node:os';
import {join} from 'node:path';
import {loadLocalRuntimeConfig} from '@rundo/protocol/runtime-config-file';
import {parseRuntimeEnvironment} from '@rundo/protocol/runtime-environment';
import {loadRundoPlugins} from '@rundo/sdk/node';
import {productionRedisWakeConfig} from '../bus/wake-config.ts';
import {startHostedPluginRuntime} from './hosted-plugin.ts';
import {startLocalRuntime} from './local.ts';
import {readConfig} from './config-file.ts';
import {createLocalAcceptanceGrant} from '../security/local-acceptance.ts';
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

export async function runLocalWebCommand(command:
  {kind:'registered';path?:string;chat?:boolean}|{kind:'plugin';path:string}){
  const stop=termination();
  try{
    const {env}=await loadLocalRuntimeConfig();
    if(productionRedisWakeConfig(env))throw Error('共享 Redis 唤醒应使用 PostgreSQL 生产入口');
    const environment=parseRuntimeEnvironment(env);
    const path=command.path??join(environment.home??env.RUNDO_DAEMON_DIR??join(homedir(),'.rundo'),'server.json');
    const config=applyRuntimeEnvironment(await readConfig(path),environment);
    const handle=command.kind==='plugin'?await startHostedPluginRuntime(config,environment.dbUrl,env):
      await startLocalRuntime(config,await loadRundoPlugins(env),environment.dbUrl);
    try{
      // Report only loopback URLs. The credential and registered paths never leave the host.
      const chat=command.kind==='registered'&&command.chat?{chat:handle.url+'/chat'}:{};
      console.log(JSON.stringify({ready:true,url:handle.url,...chat}));
      await stop.wait;
    }finally{await handle.close();}
  }catch{
    // Do not surface a config path, database URI, or error text containing credentials.
    console.error('未能启动本机生产运行端；请检查私有配置、令牌、Agent 和工作区路径；共享 Redis 唤醒请使用 PostgreSQL 生产入口。');
    process.exitCode=1;
  }finally{stop.release();}
}

/** Disposable acceptance deliberately skips all normal deployment config, plugins and external storage. */
export async function runLocalAcceptance(path:string){
  const stop=termination();
  try{
    const grant=createLocalAcceptanceGrant();
    const handle=await startLocalRuntime(await readConfig(path),undefined,undefined,grant.redeem);
    try{
      const chat=handle.url+'/chat#rundo-try='+grant.code;
      if(process.stdout.isTTY)console.log('打开临时 Codex 验收链接（5 分钟内、仅限本机）：\n'+chat);
      else console.log(JSON.stringify({ready:true,chat,expiresInSeconds:300}));
      await stop.wait;
    }finally{await handle.close();}
  }catch{
    console.error('无法启动临时 Codex 验收。请核对 Node 与已安装的 Codex ACP 适配器。');
    process.exitCode=1;
  }finally{stop.release();}
}
