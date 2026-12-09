import {createHash} from 'node:crypto';

export function productionRedisWakeConfig(env:NodeJS.ProcessEnv){
  const raw=env.REDIS_URL,namespace=env.RUNDO_STATEBUS_NAMESPACE;
  if(raw===undefined&&namespace===undefined)return;
  const invalid=()=>Error('共享唤醒配置无效；需要 Redis 地址和独立命名空间');
  let url:URL;
  try{url=new URL(raw??'');}catch{throw invalid();}
  if(!raw||!namespace||!(/^[a-z0-9][a-z0-9-]{0,39}$/).test(namespace)||
    !url.hostname||url.hash||url.search||!(/^(?:\/[0-9]{0,3})?$/).test(url.pathname)||
    !['redis:','rediss:'].includes(url.protocol)||(url.protocol==='redis:'&&!['127.0.0.1','[::1]'].includes(url.hostname)))
    throw invalid();
  // Separate production and preview channels, and avoid collisions across deployments.
  return Object.freeze({url:raw,namespace:'p'+createHash('sha256').update('production-wake:'+namespace).digest('hex').slice(0,39)});
}
