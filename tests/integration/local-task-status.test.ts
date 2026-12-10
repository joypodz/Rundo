import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {daemonRuntimeStatus} from '../../apps/cli/src/daemon/runtime-bridge.ts';
import {replyToDaemonFrame} from '../../apps/cli/src/daemon/ipc-frame.ts';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';
import {createPostgresRuntimeApp} from '../../apps/server/src/runtime/postgres-app.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {PostgresRuntimeRepository,postgresRuntimeMigration,type RuntimePostgres} from '../../packages/db/src/runtime/postgres.ts';

type Pg=RuntimePostgres & {exec(sql:string):Promise<unknown>;close():Promise<void>};
const {PGlite}=createRequire(new URL('../../packages/db/package.json',import.meta.url))('@electric-sql/pglite') as {PGlite:new()=>Pg};
const owner={tenant:'status-tenant',actor:'owner'},token='aa'.repeat(32),driverId='local-acp';
const base='/v1/runtime/tasks',text='长任务'.repeat(650),rule='Sensitive global rule';

it.each(['SQLite','PGlite'])('%s serves bounded owner-only IPC status without the long approval preview',async backend=>{
  const bind=vi.fn(async()=>undefined),options={owner,ownerToken:token,driverId,memoryWorkspace:'project',slack:{team:'TEAM',app:'APP',channel:'CHAN',user:'USER',bot:'UBOT',signingSecret:'syntheticSigningKeyOnly'},hooks:{bind,onText(){}}};
  const pg=backend==='PGlite'?new PGlite():undefined,db=pg?undefined:new DatabaseSync(':memory:');
  let close:undefined|(()=>Promise<void>);
  try{
    if(pg)await pg.exec(postgresRuntimeMigration);
    const store=pg?new PostgresRuntimeRepository(pg):new SqliteRuntimeLedger(db!);
    const server=pg?createPostgresRuntimeApp({...options,store:pg}):createRuntimeApp({...options,db:db!});
    const local=await listenRuntimeLoopback(server);close=local.close;
    const bridge=daemonRuntimeStatus(new URL(local.url).port,token)!;
    const read=(path:string,auth=token)=>server.app.request(base+path,{headers:{authorization:'Bearer rundo-owner-'+auth}});
    expect((await server.app.request(base+'/memories/global',{method:'POST',
      headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},body:JSON.stringify({body:rule})})).status).toBe(201);
    const submitted=await bridge(randomUUID(),'submit',text);
    expect(submitted).toMatchObject({id:expect.any(String),state:'queued',cancellationRequested:false});
    const id=submitted!.id,detail=await (await read('/'+id)).text();
    expect(Buffer.byteLength(detail)).toBeGreaterThan(4096); // Real owner review cannot fit an IPC status receipt.
    expect(detail).toContain(rule);expect(detail).toContain(text);
    const expected={id,state:'queued',cancellationRequested:false};
    expect(await bridge(id)).toEqual(expected);
    const status=await read('/'+id+'/status');
    expect(status.status).toBe(200);expect(status.headers.get('cache-control')).toBe('no-store');
    expect(await status.json()).toEqual({task:expected});
    // VS Code and the CLI consume the same authenticated IPC reply; no forwarding of
    // approval digests, prompts, result data or other detail fields is needed by their clients.
    const binding={directory:'/unused',token,taskStatus:bridge};
    const frame=Buffer.from(JSON.stringify({op:'task-status',token,id})+'\n');
    expect(JSON.parse(await replyToDaemonFrame(frame,Buffer.from(token),binding,'unix'))).toEqual({ok:true,task:expected});
    expect((await read('/'+id+'/status','bb'.repeat(32))).status).toBe(401);
    for(const [who,driver] of [[{...owner,actor:'other'},driverId],[{...owner,tenant:'other'},driverId],[owner,'other-driver']] as const){
      const {task}=await store.receive(who,{channel:'web',installation:'runtime',thread:'direct',messageId:randomUUID(),text:'not visible'},driver);
      expect((await read('/'+task.id+'/status')).status).toBe(404);
    }
    const hidden=await store.receive(owner,{channel:'slack',installation:'unregistered',thread:'foreign',messageId:randomUUID(),text:'not visible'},driverId);
    expect((await read('/'+hidden.task.id+'/status')).status).toBe(404);
    expect((await read('/not-an-id/status')).status).toBe(404);
    expect(await bridge(id,'cancel')).toEqual({id,state:'cancelled',cancellationRequested:true});
    const external=await store.receive(owner,{channel:'slack',installation:'slack-live-TEAM-APP',thread:'original',messageId:randomUUID(),text},driverId);
    const externalId=external.task.id,cancelled={id:externalId,state:'cancelled',cancellationRequested:true};
    const cancelPath=base+'/'+externalId+'/cancel';
    expect((await server.app.request(cancelPath+'?view=status',{method:'POST'})).status).toBe(401);
    expect(await bridge(externalId)).toEqual({...cancelled,state:'queued',cancellationRequested:false});
    expect(await bridge(externalId,'cancel')).toEqual(cancelled);
    const limited=await server.app.request(cancelPath+'?view=status',{method:'POST',headers:{authorization:'Bearer rundo-owner-'+token}});
    expect(await limited.json()).toEqual({task:cancelled});
    expect(await bridge(externalId)).toEqual(cancelled);
    const ordinary=await server.app.request(cancelPath,{method:'POST',headers:{authorization:'Bearer rundo-owner-'+token}});
    expect((await ordinary.json()).task.externalRequest).toEqual({source:'slack',text}); // Existing Web contract.
    expect(bind).not.toHaveBeenCalled();
  }finally{try{await close?.();}finally{db?.close();await pg?.close();}}
});
