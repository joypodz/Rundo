import {EventEmitter} from 'node:events';
import {expect,it,vi} from 'vitest';
import type {PgConnection} from '../../apps/server/src/storage/postgres-pool.ts';
import {startPostgresWake} from '../../apps/server/src/bus/postgres-wake.ts';

function fixture(){
  const events=new EventEmitter();
  const port={query:vi.fn(async()=>({rows:[]})),release:vi.fn(),on:events.on.bind(events)} satisfies PgConnection;
  return {port,events};
}
it('uses only schema-scoped empty wake hints and destroys or reconnects its dedicated connection',async()=>{
  vi.useFakeTimers();
  const first=fixture(),second=fixture(),channel='rundo_runtime_rundo_fixture',wake=vi.fn();
  const pool={connect:vi.fn().mockResolvedValueOnce(first.port).mockResolvedValue(second.port)};
  expect(()=>startPostgresWake(pool,'invalid; drop table',wake)).toThrow();
  const close=startPostgresWake(pool,'rundo_fixture',wake);
  try{
    await vi.advanceTimersByTimeAsync(0);
    expect(first.port.query).toHaveBeenCalledWith('LISTEN "'+channel+'"',[]);
    first.events.emit('notification',{channel:'rundo_runtime_rundo_other',payload:''});
    first.events.emit('notification',{channel,payload:'not a generic hint'});
    first.events.emit('notification',{channel,payload:''});
    expect(wake).toHaveBeenCalledTimes(1);
    first.events.emit('error',Error('fixture disconnect'));
    first.events.emit('notification',{channel,payload:''});
    expect(first.port.release).toHaveBeenCalledExactlyOnceWith(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(second.port.query).toHaveBeenCalledWith('LISTEN "'+channel+'"',[]);
    second.events.emit('notification',{channel,payload:''});
    expect(wake).toHaveBeenCalledTimes(2);
    await close();
    second.events.emit('notification',{channel,payload:''});
    expect(wake).toHaveBeenCalledTimes(2);
    expect(second.port.release).toHaveBeenCalledExactlyOnceWith(true);
  }finally{await close();vi.useRealTimers();}
});

it('coalesces wake hints and retains the fallback poll without overlapping a busy pump',async()=>{
  const [{DatabaseSync},{createRuntimeApp},{listenRuntimeLoopback}]=await Promise.all([
    import('node:sqlite'),import('../../apps/server/src/runtime/app.ts'),import('../../apps/server/src/runtime/loopback.ts'),
  ]);
  const db=new DatabaseSync(':memory:');
  const runtime=createRuntimeApp({db,owner:{tenant:'fixture',actor:'owner'},ownerToken:'de'.repeat(32),driverId:'local-acp',
    hooks:{async bind(){return undefined;},onText(){}}});
  vi.useFakeTimers();
  let done:()=>void=()=>{};
  const pump=vi.fn(async()=>1).mockImplementationOnce(()=>new Promise<number>(resolve=>{done=()=>resolve(1);}));
  const handle=await listenRuntimeLoopback({app:runtime.app,pump,close:runtime.close});
  try{
    await vi.advanceTimersByTimeAsync(0);
    expect(pump).toHaveBeenCalledTimes(1);
    for(let burst=0;burst<5;burst++)handle.wake();
    await vi.advanceTimersByTimeAsync(100);
    expect(pump).toHaveBeenCalledTimes(1);
    done();
    await vi.advanceTimersByTimeAsync(25);
    expect(pump).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(250);
    expect(pump).toHaveBeenCalledTimes(3);
  }finally{done();await handle.close();db.close();vi.useRealTimers();}
});
