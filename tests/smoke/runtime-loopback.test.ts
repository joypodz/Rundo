import {DatabaseSync} from 'node:sqlite';
import {request} from 'node:http';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';

it('binds the production listener to IPv4 loopback and refuses mismatched Host',async()=>{
  const db=new DatabaseSync(':memory:');
  const bind=vi.fn(async()=>undefined);
  const runtime=createRuntimeApp({db,driverId:'local-acp',owner:{tenant:'fixture',actor:'owner'},
    ownerToken:'aa'.repeat(32),hooks:{bind,onText:()=>{}}});
  let close:()=>Promise<void>=runtime.close;
  try{
    const server=await listenRuntimeLoopback(runtime);
    close=server.close;
    expect(new URL(server.url).hostname).toBe('127.0.0.1');
    expect(await (await fetch(server.url+'/healthz')).json()).toEqual({ok:true});
    expect(await new Promise((resolve,reject)=>{
      const req=request(server.url+'/healthz',{headers:{host:'localhost'}},res=>{
        res.resume();resolve(res.statusCode);
      });
      req.on('error',reject);req.end();
    })).toBe(421);
    expect(bind).not.toHaveBeenCalled();
    await close();
    await expect(fetch(server.url+'/healthz')).rejects.toThrow();
  }finally{await close();db.close();}
});
