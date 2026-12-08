import {createHash,randomUUID} from 'node:crypto';
import {createClient} from '@redis/client';
import type {ExternalScope,Inbound} from '@rundo/protocol';

type Command=(args:string[])=>Promise<unknown>;
const release="if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) else return 0 end";
export class RedisIngressUnavailable extends Error{}
export const ingressLeaseMs=10_000;

/** Redis only arbitrates in-flight attempts. SQL remains the durable receipt and idempotency source. */
export function redisIngressLease(command:Command,namespace:string){
  if(!/^[a-z0-9][a-z0-9-]{0,39}$/.test(namespace))throw Error('无效的 Redis 接单命名空间');
  return async <T>(scope:ExternalScope,event:Inbound,work:()=>T|Promise<T>):Promise<T>=>{
    if(scope.channel!==event.channel||scope.installation!==event.installation)
      throw new RedisIngressUnavailable('渠道范围不符');
    const hash=createHash('sha256').update(JSON.stringify([scope.tenant,event.channel,event.installation,event.thread,event.messageId])).digest('hex');
    const key='rundo:ingress:v1:'+namespace+':'+hash,token=randomUUID();
    let result:unknown;
    try{result=await command(['SET',key,token,'NX','PX',String(ingressLeaseMs)]);}
    catch{throw new RedisIngressUnavailable('Redis 接单协调不可用');}
    if(result!=='OK')throw new RedisIngressUnavailable('同一消息正在接单，请重试');
    try{return await work();}
    finally{
      // A lost release safely expires; only the matching lease may be deleted.
      await command(['EVAL',release,'1',key,token]).catch(()=>{});
    }
  };
}

export function createRedisIngress(env:NodeJS.ProcessEnv){
  const raw=env.RUNDO_REDIS_INGRESS_URL,namespace=env.RUNDO_REDIS_INGRESS_NAMESPACE;
  if(raw===undefined&&namespace===undefined)return undefined;
  let url:URL;
  try{url=new URL(raw??'');}catch{throw Error('无效的 Redis 接单地址');}
  if(!namespace||!url.hostname||url.hash||url.search||!/^(?:\/[0-9]{0,3})?$/.test(url.pathname)||
    !['rediss:','redis:'].includes(url.protocol)||
    (url.protocol==='redis:'&&!['127.0.0.1','[::1]'].includes(url.hostname)))
    throw Error('Redis 接单仅支持 TLS，或本机回环明文；必须指定独立命名空间');
  if(!/^[a-z0-9][a-z0-9-]{0,39}$/.test(namespace))throw Error('无效的 Redis 接单命名空间');
  const client=createClient({url:raw,disableOfflineQueue:true,commandsQueueMaxLength:32,socket:{connectTimeout:700,reconnectStrategy:false}});
  client.on('error',()=>{}); // Never print URL, credential, tenant or command values.
  let connecting:Promise<unknown>|undefined,closed=false;
  const command:Command=async args=>{
    if(closed)throw new RedisIngressUnavailable('Redis 已关闭');
    if(!client.isReady){
      connecting??=client.connect().finally(()=>{connecting=undefined;});
      await connecting;
    }
    return await client.withCommandOptions({timeout:600,rejectInFlight:true}).sendCommand(args);
  };
  return {
    run:redisIngressLease(command,namespace),
    close(){closed=true;if(client.isOpen)client.destroy();},
  };
}

export type RedisIngress=NonNullable<ReturnType<typeof createRedisIngress>>;
