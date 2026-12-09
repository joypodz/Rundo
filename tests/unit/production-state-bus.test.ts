import {expect,it,vi} from 'vitest';
import {createStateBus,memoryStateBus,memoryWorkerWakeBus,stateBusWorkerWake} from '../../packages/core/src/index.ts';
import {redisExpiringState} from '../../apps/server/src/production-redis-state.ts';

it('keeps task/node hints isolated, bounds memory values, and does not release a replacement lease',async()=>{
  let now=1000;
  const state=memoryStateBus(()=>now),task=vi.fn(),node=vi.fn();
  const stop=stateBusWorkerWake(state).subscribe(task);
  state.subscribe('nodes',node);
  state.subscribe('nodes',()=>{throw Error('observer fault');});
  state.publish('nodes','changed');
  expect(node).toHaveBeenCalledExactlyOnceWith('changed');
  expect(task).not.toHaveBeenCalled();
  state.publish('tasks','changed');
  expect(task).toHaveBeenCalledTimes(1);
  stop();state.publish('tasks','changed');
  expect(task).toHaveBeenCalledTimes(1);

  const lease=await state.acquireLock('owner:slot',100);
  expect(lease).toBeDefined();
  expect(await state.acquireLock('owner:slot',100)).toBeUndefined();
  await state.set('owner:slot','public fixture metadata',100);
  expect(await state.get('owner:slot')).toBe('public fixture metadata');
  now=1100;
  const next=await state.acquireLock('owner:slot',100);
  expect(next).toBeDefined();
  expect(await state.get('owner:slot')).toBeUndefined();
  now=1050; // Clock rollback cannot restore expired state or steal a valid replacement.
  expect(await lease!.release()).toBe(false);
  expect(await state.acquireLock('owner:slot',100)).toBeUndefined();
  expect(await next!.release()).toBe(true);
  await expect(state.set('../../workspace','not a valid key',100)).rejects.toThrow();
  await expect(state.set('node','é'.repeat(513),100)).rejects.toThrow();
  for(const ttl of [0,NaN,-1,120001])await expect(state.acquireLock('node',ttl)).rejects.toThrow();
  state.close();
  await expect(state.get('node')).rejects.toThrow();
  expect(()=>state.publish('nodes','changed')).toThrow();
});

it('does not silently evict a memory lease when its bounded store is full',async()=>{
  let now=1;
  const bus=memoryStateBus(()=>now);
  try{
    for(let n=0;n<256;n++)expect(await bus.acquireLock('slot:'+n,100)).toBeDefined();
    await expect(bus.set('overflow','fixture',100)).rejects.toThrow();
    expect(await bus.acquireLock('slot:0',100)).toBeUndefined();
    now+=101;
    await bus.set('overflow','fixture',100);
    expect(await bus.get('overflow')).toBe('fixture');
  }finally{bus.close();}
});

it('uses shared namespaces and atomic release with Redis, and never creates a local fallback on a fault',async()=>{
  let now=1000,fault=false;
  const state=new Map<string,{value:string;expires:number}>();
  const read=(key:string)=>{
    const current=state.get(key);
    if(current&&current.expires>now)return current.value;
    state.delete(key);return null;
  };
  const send=vi.fn(async(parts:readonly string[])=>{
    if(fault)throw Error('fixture redis://credential@example.invalid');
    const [op,key,value,option,ttl,flag]=parts;
    if(op==='SET'){
      expect(option).toBe('PX');
      if(flag==='NX'&&read(key)!==null)return null;
      state.set(key,{value,expires:now+Number(ttl)});return 'OK';
    }
    if(op==='GET')return read(key);
    if(op==='EVAL'){
      expect(key).toContain("redis.call('GET',KEYS[1]) == ARGV[1]");
      expect(key).toContain("redis.call('DEL',KEYS[1])");
      expect(value).toBe('1');
      if(read(option)!==ttl)return 0;
      return state.delete(option)?1:0;
    }
    throw Error('unexpected command');
  });
  const a=createStateBus(memoryWorkerWakeBus,redisExpiringState('shared',send,()=>{}));
  const b=createStateBus(memoryWorkerWakeBus,redisExpiringState('shared',send,()=>{}));
  const isolated=createStateBus(memoryWorkerWakeBus,redisExpiringState('another',send,()=>{}));
  try{
    await a.set('owner:ready','fixture',100);
    expect(await b.get('owner:ready')).toBe('fixture');
    expect(await isolated.get('owner:ready')).toBeUndefined();
    const contested=await Promise.all([a.acquireLock('owner:ready',100),b.acquireLock('owner:ready',100)]);
    expect(contested.filter(Boolean)).toHaveLength(1);
    now+=101;
    expect(await b.get('owner:ready')).toBeUndefined();
    const replacement=await b.acquireLock('owner:ready',100);
    expect(replacement).toBeDefined();
    await expect(contested.find(Boolean)!.release()).resolves.toBe(false);
    expect(await a.acquireLock('owner:ready',100)).toBeUndefined();
    fault=true;
    await expect(a.get('owner:ready')).rejects.toThrow(/^共享状态总线暂不可用$/);
    await expect(a.acquireLock('new-slot',100)).rejects.toThrow(/^共享状态总线暂不可用$/);
    fault=false;
    expect(await replacement!.release()).toBe(true);
    expect(await a.acquireLock('new-slot',100)).toBeDefined();
    // Transient lock identifiers never share a key with metadata containing ordinary values.
    expect(send.mock.calls.some(([parts])=>parts[1]==='rundo:state:v1:shared:lease:owner:ready')).toBe(true);
    expect(send.mock.calls.some(([parts])=>parts[1]==='rundo:state:v1:shared:value:owner:ready')).toBe(true);
  }finally{a.close();b.close();isolated.close();}
});
