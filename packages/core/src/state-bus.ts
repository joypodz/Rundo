import {memoryWorkerWakeBus,type WorkerWakeBus} from './worker-wake-bus.ts';

export const stateBusChannels=['tasks','nodes'] as const;
export type StateBusChannel=(typeof stateBusChannels)[number];
export type StateBusEvent='changed';
export type StateLease=Readonly<{release():Promise<boolean>}>;

/** Expiring side state and hints only. Neither a value nor a lease authorizes execution. */
export interface StateBus {
  publish(channel:StateBusChannel,event:StateBusEvent):void;
  subscribe(channel:StateBusChannel,receive:(event:StateBusEvent)=>void):()=>void;
  get(key:string):Promise<string|undefined>;
  set(key:string,value:string,ttlMs:number):Promise<void>;
  acquireLock(key:string,ttlMs:number):Promise<StateLease|undefined>;
  close():void;
}
export type ExpiringStateStore=Readonly<{
  read(key:string):Promise<string|undefined>;
  write(key:string,value:string,ttlMs:number,ifEmpty:boolean):Promise<boolean>;
  release(key:string,ownerToken:string):Promise<boolean>;
  close():void;
}>;
const invalid=()=>Error('状态总线暂不可用或参数无效');
const keyPattern=/^[a-z0-9][a-z0-9:_-]{0,95}$/;
const maxTtl=120_000,maxValue=1024;
const valueValid=(value:unknown):value is string=>typeof value==='string'&&new TextEncoder().encode(value).byteLength<=maxValue;

export function createStateBus(signals:(channel:StateBusChannel)=>WorkerWakeBus,store:ExpiringStateStore):StateBus{
  let closed=false;
  const buses=new Map<StateBusChannel,WorkerWakeBus>();
  function select(channel:StateBusChannel){
    if(closed||!stateBusChannels.includes(channel))throw invalid();
    const prior=buses.get(channel);
    if(prior)return prior;
    const bus=signals(channel);buses.set(channel,bus);
    return bus;
  }
  function checked(key:string,ttl?:number){
    if(closed||typeof key!=='string'||!keyPattern.test(key)||
      (ttl!==undefined&&(!Number.isSafeInteger(ttl)||ttl<1||ttl>maxTtl)))throw invalid();
  }
  return Object.freeze<StateBus>({
    publish(channel,event){
      if(event!=='changed')throw invalid();
      select(channel).publish();
    },
    subscribe(channel,receive){return select(channel).subscribe(()=>receive('changed'));},
    async get(key){
      checked(key);
      const value=await store.read('value:'+key);
      if(value!==undefined&&!valueValid(value))throw invalid();
      return value;
    },
    async set(key,value,ttlMs){
      if(ttlMs===undefined)throw invalid();
      checked(key,ttlMs);
      if(!valueValid(value)||!await store.write('value:'+key,value,ttlMs,false))throw invalid();
    },
    async acquireLock(key,ttlMs){
      if(ttlMs===undefined)throw invalid();
      checked(key,ttlMs);
      const scoped='lease:'+key,token=crypto.randomUUID();
      if(!await store.write(scoped,token,ttlMs,true))return;
      // Compare the original holder atomically. An expired holder must not release a replacement.
      return Object.freeze({release:()=>closed?Promise.reject(invalid()):store.release(scoped,token)});
    },
    close(){
      if(closed)return;
      closed=true;
      for(const bus of buses.values())bus.close();
      buses.clear();store.close();
    },
  });
}

export function memoryStateBus(clock=()=>performance.now()):StateBus{
  const map=new Map<string,{value:string;until:number}>();
  let watermark=0;
  function at(){
    const observed=clock();
    if(!Number.isFinite(observed)||observed<0)throw invalid();
    watermark=Math.max(watermark,observed);
    return watermark;
  }
  function read(key:string,now:number){
    const previous=map.get(key);
    if(previous&&previous.until>now)return previous.value;
    map.delete(key);
  }
  return createStateBus(memoryWorkerWakeBus,{
    async read(key){return read(key,at());},
    async write(key,value,ttl,ifEmpty){
      const now=at(),prior=read(key,now);
      if(ifEmpty&&prior!==undefined)return false;
      if(prior===undefined&&map.size>=256){
        for(const [id,entry] of map)if(entry.until<=now)map.delete(id);
        if(map.size>=256)throw invalid();
      }
      map.set(key,{value,until:now+ttl});return true;
    },
    async release(key,token){
      if(read(key,at())!==token)return false;
      return map.delete(key);
    },
    close(){map.clear();},
  });
}

export function stateBusWorkerWake(bus:StateBus):WorkerWakeBus{
  return {
    publish:()=>bus.publish('tasks','changed'),
    subscribe:wake=>bus.subscribe('tasks',wake),
    close:()=>bus.close(),
  };
}
