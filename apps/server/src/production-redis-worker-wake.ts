import {memoryWorkerWakeBus,type WorkerWakeBus} from '@rundo/core';
import {createRedisTaskWake,type TaskWake} from './redis-task-wake.ts';
import type {productionRedisWakeConfig} from './production-wake-config.ts';

/** Reuse only the bounded Redis transport; production hints are emitted by committed ledger writes. */
export function redisWorkerWakeBus(hints:TaskWake):WorkerWakeBus{
  const local=memoryWorkerWakeBus(),stop=new AbortController();
  let reading=false;
  return {
    subscribe(wake){
      const unlisten=local.subscribe(wake);
      if(!reading){
        reading=true;
        void (async()=>{
          let before=hints.stamp();
          while(!stop.signal.aborted){
            await hints.wait(before,1000,stop.signal);
            const after=hints.stamp();
            if(after!==before&&!stop.signal.aborted)local.publish();
            before=after;
          }
        })().catch(()=>{/* Worker still scans the same durable ledger. */});
      }
      return unlisten;
    },
    publish(){if(!stop.signal.aborted)hints.notify();},
    close(){stop.abort();local.close();hints.close();},
  };
}

export function createProductionRedisWorkerWake(settings:NonNullable<ReturnType<typeof productionRedisWakeConfig>>){
  const hints=createRedisTaskWake({RUNDO_REDIS_EVENTS_URL:settings.url,RUNDO_REDIS_EVENTS_NAMESPACE:settings.namespace});
  if(!hints)throw Error('共享唤醒配置无效');
  return redisWorkerWakeBus(hints);
}
