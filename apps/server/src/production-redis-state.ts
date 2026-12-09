import {createClient} from '@redis/client';
import type {ExpiringStateStore} from '@rundo/core';
import type {productionRedisWakeConfig} from './production-wake-config.ts';

type Settings=NonNullable<ReturnType<typeof productionRedisWakeConfig>>;
type Command=(parts:readonly string[])=>Promise<unknown>;
const unavailable=()=>Error('共享状态总线暂不可用');
const compareRelease="if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0";

/** Redis stays a transient advisory store. Never fall back to independent local leases after a fault. */
export function redisExpiringState(namespace:string,send:Command,close:()=>void):ExpiringStateStore{
  if(!/^[a-z0-9][a-z0-9-]{0,39}$/.test(namespace))throw unavailable();
  const prefix='rundo:state:v1:'+namespace+':';
  async function invoke(parts:readonly string[]){
    try{return await send(parts);}catch{throw unavailable();}
  }
  return Object.freeze({
    async read(key){
      const result=await invoke(['GET',prefix+key]);
      if(result===null)return;
      if(typeof result!=='string')throw unavailable();
      return result;
    },
    async write(key,value,ttlMs,ifEmpty){
      const reply=await invoke(['SET',prefix+key,value,'PX',String(ttlMs),...(ifEmpty?['NX']:[])]);
      if(reply==='OK')return true;
      if(ifEmpty&&reply===null)return false;
      throw unavailable();
    },
    async release(key,token){
      const reply=await invoke(['EVAL',compareRelease,'1',prefix+key,token]);
      if(reply!==0&&reply!==1)throw unavailable();
      return reply===1;
    },
    close,
  });
}

export function connectRedisExpiringState(settings:Settings):ExpiringStateStore{
  const client=createClient({url:settings.url,disableOfflineQueue:true,commandsQueueMaxLength:32,maintNotifications:'disabled',
    socket:{connectTimeout:600,reconnectStrategy:false}});
  client.on('error',()=>{}); // The provider URL and command arguments must stay out of logs.
  let closing=false,opening:Promise<unknown>|undefined;
  return redisExpiringState(settings.namespace,async parts=>{
    if(closing)throw unavailable();
    if(!client.isReady){
      opening??=client.connect().finally(()=>{opening=undefined;});
      await opening;
    }
    if(closing||!client.isReady)throw unavailable();
    return client.withCommandOptions({timeout:600,rejectInFlight:true}).sendCommand([...parts]);
  },()=>{
    closing=true;
    if(client.isOpen)client.destroy();
  });
}
