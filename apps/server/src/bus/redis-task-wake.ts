import {createClient} from '@redis/client';
import {setTimeout as delay} from 'node:timers/promises';

/** No task, actor, cursor, or state travels on the Redis channel. */
export type TaskWake={
  stamp():number;
  wait(previous:number,maxMs:number,signal:AbortSignal):Promise<void>;
  notify():void;
  close():void;
};
type Transport={
  subscribe(receive:(message:string)=>void):void;
  publish():Promise<unknown>;
  close():void;
};
const interval=50;

export function taskWakeBus(transport:Transport,now=()=>performance.now()):TaskWake{
  let stamp=0,lastWake=-Infinity,lastPublish=-Infinity,publishing=false,closed=false;
  const waiters=new Set<()=>void>();
  const receive=(message:string)=>{
    const at=now();
    if(closed||message!=='1'||at-lastWake<interval)return;
    lastWake=at;stamp++;
    for(const finish of waiters)finish();
  };
  return {
    stamp:()=>stamp,
    async wait(previous,maxMs,signal){
      if(signal.aborted||previous!==stamp)return;
      if(closed||waiters.size>=16){
        await delay(maxMs,undefined,{signal,ref:false}).catch(()=>{});
        return;
      }
      return new Promise<void>(resolve=>{
        const finish=()=>{
          clearTimeout(timer);
          waiters.delete(finish);
          signal.removeEventListener('abort',finish);
          resolve();
        };
        const timer=setTimeout(finish,maxMs);
        timer.unref();
        signal.addEventListener('abort',finish,{once:true});
        waiters.add(finish);
        // Install the waiter before starting or reconnecting the subscriber.
        try{transport.subscribe(receive);}catch{/* The SQL polling deadline still fires. */}
      });
    },
    notify(){
      receive('1'); // Local owner streams need not wait for the Redis round trip.
      const at=now();
      if(closed||publishing||at-lastPublish<interval)return;
      lastPublish=at;publishing=true;
      void Promise.resolve().then(()=>closed?undefined:transport.publish()).catch(()=>{}).finally(()=>{publishing=false;});
    },
    close(){
      if(closed)return;
      closed=true;
      for(const finish of waiters)finish();
      transport.close();
    },
  };
}

export function isTaskWakeMutation(method:string,path:string){
  return method==='POST'&&/^\/v1\/tasks(?:\/[a-f0-9-]{36}\/(?:approval|cancel|children))?$/i.test(path);
}

export function createRedisTaskWake(env:NodeJS.ProcessEnv){
  const raw=env.RUNDO_REDIS_EVENTS_URL,namespace=env.RUNDO_REDIS_EVENTS_NAMESPACE;
  if(raw===undefined&&namespace===undefined)return undefined;
  let url:URL;
  try{url=new URL(raw??'');}catch{throw Error('无效的 Redis 状态提示地址');}
  if(!namespace||!(/^[a-z0-9][a-z0-9-]{0,39}$/).test(namespace)||!url.hostname||url.hash||url.search||
    !/^(?:\/[0-9]{0,3})?$/.test(url.pathname)||!['redis:','rediss:'].includes(url.protocol)||
    (url.protocol==='redis:'&&!['127.0.0.1','[::1]'].includes(url.hostname)))
    throw Error('Redis 状态提示要求独立命名空间，并使用 TLS 或本机回环');
  const channel='rundo:task-wake:v1:'+namespace;
  const make=()=>{
    const client=createClient({url:raw,disableOfflineQueue:true,commandsQueueMaxLength:4,maintNotifications:'disabled',
      socket:{connectTimeout:600,reconnectStrategy:false}});
    client.on('error',()=>{}); // Never log connection strings or payloads.
    return client;
  };
  const writer=make(),reader=make();
  let connecting=false,subscribed=false,nextAttempt=0,nextPublishAttempt=0,closed=false;
  return taskWakeBus({
    subscribe(receive){
      if(closed||connecting||(subscribed&&reader.isReady)||performance.now()<nextAttempt)return;
      connecting=true;subscribed=false;nextAttempt=performance.now()+1000;
      // Put a deadline on subscription acknowledgement too; disconnect on uncertainty.
      const expiry=setTimeout(()=>{if(reader.isOpen)reader.destroy();},900);
      expiry.unref();
      void (async()=>{
        if(!reader.isReady)await reader.connect();
        if(closed)return;
        await reader.subscribe(channel,receive);
        subscribed=true;
      })().catch(()=>{if(reader.isOpen)reader.destroy();})
        .finally(()=>{clearTimeout(expiry);connecting=false;});
    },
    async publish(){
      if(closed)return;
      if(!writer.isReady){
        const at=performance.now();
        if(at<nextPublishAttempt)return;
        nextPublishAttempt=at+1000;
        await writer.connect();
      }
      if(!closed)await writer.withCommandOptions({timeout:600,rejectInFlight:true}).sendCommand(['PUBLISH',channel,'1']);
    },
    close(){closed=true;if(reader.isOpen)reader.destroy();if(writer.isOpen)writer.destroy();},
  });
}
