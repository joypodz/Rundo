import {createHash} from 'node:crypto';
import {parseRuntimeEnvironment} from '@rundo/protocol/runtime-environment';

export function productionRedisWakeConfig(env:NodeJS.ProcessEnv){
  const raw=parseRuntimeEnvironment(env).redisUrl,namespace=env.RUNDO_STATEBUS_NAMESPACE;
  if(raw===undefined&&namespace===undefined)return;
  if(!raw||!namespace||!/^[a-z0-9][a-z0-9-]{0,39}$/.test(namespace))
    throw Error('共享唤醒配置无效；需要 Redis 地址和独立命名空间');
  // Separate production and preview channels, and avoid collisions across deployments.
  return Object.freeze({url:raw,namespace:'p'+createHash('sha256').update('production-wake:'+namespace).digest('hex').slice(0,39)});
}
