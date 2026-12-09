import {expect,it,vi} from 'vitest';
import {memoryWorkerWakeBus} from '../../packages/core/src/worker-wake-bus.ts';
import {productionRedisWakeConfig} from '../../apps/server/src/production-wake-config.ts';
import {redisWorkerWakeBus} from '../../apps/server/src/production-redis-worker-wake.ts';
import {taskWakeBus} from '../../apps/server/src/redis-task-wake.ts';

it('uses an in-process bus without services, isolates hint errors and releases subscriptions',()=>{
  const bus=memoryWorkerWakeBus(),working=vi.fn();
  bus.subscribe(()=>{throw Error('isolated listener');});
  const unsubscribe=bus.subscribe(working);
  bus.publish();
  expect(working).toHaveBeenCalledTimes(1);
  unsubscribe();bus.publish();bus.close();bus.publish();
  expect(working).toHaveBeenCalledTimes(1);
});

it('requires scoped explicit Redis settings and never allows insecure remote coordination',()=>{
  expect(productionRedisWakeConfig({})).toBeUndefined();
  for(const env of [
    {REDIS_URL:'redis://127.0.0.1'},
    {RUNDO_STATEBUS_NAMESPACE:'team'},
    {REDIS_URL:'redis://remote.invalid',RUNDO_STATEBUS_NAMESPACE:'team'},
    {REDIS_URL:'rediss://remote.invalid?unsafe=true',RUNDO_STATEBUS_NAMESPACE:'team'},
  ])expect(()=>productionRedisWakeConfig(env)).toThrow();
  const normal=productionRedisWakeConfig({REDIS_URL:'rediss://remote.invalid',RUNDO_STATEBUS_NAMESPACE:'team-fixture'});
  const rotated=productionRedisWakeConfig({REDIS_URL:'redis://127.0.0.1',RUNDO_STATEBUS_NAMESPACE:'team-fixture'});
  expect(normal?.namespace).toEqual(rotated?.namespace);
  expect(normal?.namespace).not.toEqual(productionRedisWakeConfig({REDIS_URL:'rediss://remote.invalid',RUNDO_STATEBUS_NAMESPACE:'other'})?.namespace);
});

it('validates empty Redis hints, survives a missed delivery, and coalesces duplicates',async()=>{
  const endpoints=new Set<(event:string)=>void>();
  let now=0,attached=false,receive:(event:string)=>void=()=>{};
  const write=vi.fn(async()=>{for(const send of endpoints)send('1');});
  const left=redisWorkerWakeBus(taskWakeBus({subscribe(fn){endpoints.add(fn);},publish:write,close(){}},()=>now));
  const right=redisWorkerWakeBus(taskWakeBus({subscribe(fn){receive=event=>{if(attached)fn(event);};endpoints.add(receive);},
    publish:vi.fn(),close(){}},()=>now));
  const wakeLeft=vi.fn(),wakeRight=vi.fn();
  left.subscribe(wakeLeft);right.subscribe(wakeRight);
  try{
    left.publish();await vi.waitFor(()=>expect(wakeLeft).toHaveBeenCalledTimes(1));
    expect(wakeRight).not.toHaveBeenCalled();
    attached=true;now+=100;
    receive('arbitrary payload');
    expect(wakeRight).not.toHaveBeenCalled();
    left.publish();
    await vi.waitFor(()=>expect(wakeRight).toHaveBeenCalledTimes(1));
    receive('1');receive('1');
    expect(wakeRight).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(2);
  }finally{left.close();right.close();}
});
