import {productionRedisWakeConfig} from './production-wake-config.ts';
import {startHostedPluginRuntime} from './runtime-hosted-plugin.ts';
import {loadRundoPlugins} from '@rundo/sdk/node';
import {startLocalRuntime} from './runtime-local.ts';
import {readConfig} from './runtime-config-file.ts';

function termination(){
  let stop!:()=>void;
  const wait=new Promise<void>(resolve=>{
    stop=resolve;
    process.once('SIGINT',stop);
    process.once('SIGTERM',stop);
  });
  return {wait,release(){
    process.off('SIGINT',stop);
    process.off('SIGTERM',stop);
  }};
}

const [option,path,...rest]=process.argv.slice(2);
if((option!=='--config'&&option!=='--plugin-config')||!path||rest.length){
  console.error('用法：node apps/server/src/production-local-cli.ts < --config | --plugin-config > <私有配置的物理绝对路径>');
  process.exitCode=1;
}else{
  const stop=termination();
  try{
    if(productionRedisWakeConfig(process.env))throw Error('共享 Redis 唤醒应使用 PostgreSQL 生产入口');
    const config=await readConfig(path);
    const handle=option==='--plugin-config'?await startHostedPluginRuntime(config):
      await startLocalRuntime(config,await loadRundoPlugins());
    try{
      // The address locates the service; the credential and registered paths never leave the host.
      console.log(JSON.stringify({ready:true,url:handle.url}));
      await stop.wait;
    }finally{await handle.close();}
  }catch{
    console.error('未能启动本机生产运行端；请检查私有配置、令牌、Agent 和工作区路径；共享 Redis 唤醒请使用 PostgreSQL 生产入口。');
    process.exitCode=1;
  }finally{stop.release();}
}
