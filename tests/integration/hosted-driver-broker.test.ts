import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {startHostedDriverBroker} from '../../apps/server/src/runtime/hosted-driver-broker.ts';
import {enrollHostedPluginRuntime} from '../../apps/server/src/runtime/hosted-plugin-enrollment.ts';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {createPostgresRuntimeApp} from '../../apps/server/src/runtime/postgres-app.ts';
import {postgresRuntimeMigration,type RuntimePostgres} from '../../packages/db/src/runtime/postgres.ts';
import {initLocalToken} from '../../packages/protocol/src/local/token.ts';

type Pg=RuntimePostgres&{exec(sql:string):Promise<unknown>;close():Promise<void>};
const {PGlite}=createRequire(new URL('../../packages/db/package.json',import.meta.url))('@electric-sql/pglite') as {PGlite:new()=>Pg};
const skip=!['linux','darwin'].includes(process.platform);
const key='SYNTHETIC_RUNDO_SERVER_SENTINEL';

type Event={name:string;pid:number;ppid:number;inherited:boolean;keys?:string[]};
async function withFixture(fn:(f:Awaited<ReturnType<typeof fixture>>)=>Promise<void>){
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-broker-proof-')));
  try{await fn(await fixture(root));}finally{await rm(root,{recursive:true,force:true});}
}
async function fixture(root:string){
  const plugins=join(root,'plugins'),directory=join(root,'data'),log=join(root,'events');
  await mkdir(plugins,{mode:0o700});await initLocalToken(directory);
  // Deliberately uses process-local state: recreating a provider per RPC would lose the run.
  const source=`import {appendFileSync} from 'node:fs';
    const log=(name,keys)=>appendFileSync(${JSON.stringify(log)},JSON.stringify({name,keys,pid:process.pid,ppid:process.ppid,inherited:Object.hasOwn(process.env,${JSON.stringify(key)})})+'\\n');
    log('module');const started=new Map();const byId=new Map();
    export default {id:'fixture',apiVersion:1,setup(ctx){log('setup');ctx.registerDriver('held',{
      capabilities:{protocolVersion:1,execution:'hosted',recoveryLookup:true,cancellation:true},
      async start(r,who){log('start',[...Object.keys(r),...Object.keys(who)].sort());started.set(r.idempotencyKey,r.runId);byId.set(r.runId,'running');
        if(r.prompt==='crash')process.exit(17);
        if(r.prompt==='bad-handle')return {externalId:' '+r.runId};
        if(r.prompt==='never')return new Promise(()=>{});
        return {externalId:r.runId};},
      async lookup(key){log('lookup');const id=started.get(key);return id?{externalId:id}:undefined;},
      async getStatus(id){log('status');if(!byId.has(id))throw Error('private provider diagnostic');return {state:byId.get(id)};},
      async requestCancel(id){log('cancel');byId.set(id,'cancelled');}
    });}};`;
  await writeFile(join(plugins,'fixture.mjs'),source,{mode:0o600});
  const sha256=createHash('sha256').update(source).digest('hex');
  const rows=async():Promise<Event[]>=>{try{return (await readFile(log,'utf8')).trim().split('\n').map(s=>JSON.parse(s));}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}};
  return {directory,plugins,sha256,rows,init:{op:'init',directory:plugins,driver:'fixture:held',sha256} as const};
}

it.skipIf(skip).each(['SQLite','PGlite'])('%s keeps hosted setup and all approved work outside the server process',async backend=>{
  await withFixture(async f=>{
    const pg=backend==='PGlite'?new PGlite():undefined,db=pg?undefined:new DatabaseSync(':memory:');
    let appClose:undefined|(()=>Promise<void>),brokerClose:undefined|(()=>Promise<void>);
    const old=process.env[key];process.env[key]='test-only';
    try{
      if(pg)await pg.exec(postgresRuntimeMigration);
      const config={directory:f.directory,tenant:'fixture',owner:'owner',port:0,driver:f.init.driver,entrySha256:f.sha256,deploymentRevision:'one'};
      const env={RUNDO_PLUGINS_DIR:f.plugins};
      await expect(enrollHostedPluginRuntime({...config,entrySha256:'0'.repeat(64)},env)).rejects.toThrow('扩展加载或注册失败');
      expect(await f.rows()).toEqual([]);
      const host=await enrollHostedPluginRuntime(config,env);brokerClose=host.closeBroker;
      const app=pg?createPostgresRuntimeApp({...host,store:pg}):createRuntimeApp({...host,db:db!});appClose=app.close;
      const call=(path:string,body?:object,authorized=true)=>app.app.request('/v1/runtime/tasks'+path,{method:body?'POST':'GET',
        headers:{authorization:authorized?'Bearer rundo-owner-'+host.ownerToken:'invalid','content-type':'application/json'},body:body?JSON.stringify(body):undefined});
      const {task}=await (await call('',{messageId:randomUUID(),text:'hold'})).json();
      const approval={approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'};
      expect((await call('/'+task.id+'/approval',approval,false)).status).toBe(401);
      expect((await call('/'+task.id+'/approval',{...approval,actionDigest:'0'.repeat(64)})).status).toBe(409);
      await app.pump();const boot=await f.rows();expect(boot.map(x=>x.name)).toEqual(['module','setup']);
      expect(boot[0].pid).not.toBe(process.pid);expect(boot[0].ppid).toBe(process.pid);
      expect((await call('/'+task.id+'/approval',approval)).status).toBe(200);
      const read=async()=>(await (await call('/'+task.id)).json()).task;
      await vi.waitFor(async()=>{await app.pump();expect((await read()).state).toBe('running');},{timeout:5000});
      // Authorized lookup is a read on the same provider; never launch on a lookup miss.
      expect(await host.hostedPlugin.driver.lookup?.(task.id+':start')).toEqual({externalId:task.id});
      expect(await host.hostedPlugin.driver.lookup?.(randomUUID()+':start')).toBeUndefined();
      await call('/'+task.id+'/cancel',{});
      await vi.waitFor(async()=>{await app.pump();expect((await read()).state).toBe('cancelled');},{timeout:5000});
      const rows=await f.rows();expect(rows.filter(x=>x.name==='start')).toHaveLength(1);
      expect(rows.find(x=>x.name==='start')?.keys).toEqual(['actor','idempotencyKey','prompt','runId','tenant']);
      expect(rows.map(x=>x.name)).toEqual(expect.arrayContaining(['lookup','status','cancel']));
      expect(rows.every(x=>x.pid===boot[0].pid&&x.ppid===process.pid&&!x.inherited)).toBe(true);
      await expect(host.hostedPlugin.driver.getStatus(' '+task.id)).rejects.toThrow();
      // Once a start was consumed, a crashed provider cannot be reconstructed implicitly.
      // New approved tasks must remain queued while its broker is unavailable.
      const enqueue=async(text:string)=>{
        const {task:t}=await (await call('',{messageId:randomUUID(),text})).json();
        expect((await call('/'+t.id+'/approval',{decision:'approve',approvalId:t.approval.id,actionDigest:t.approval.actionDigest})).status).toBe(200);
        return t.id as string;
      };
      const uncertain=await enqueue('crash');await app.pump();
      const next=await enqueue('hold');
      await app.pump();await app.pump();
      const state=async(id:string)=>(await(await call('/'+id)).json()).task.state;
      expect(await state(uncertain)).toBe('submitting');expect(await state(next)).toBe('queued');
      expect((await f.rows()).filter(x=>x.name==='start')).toHaveLength(2);
      await brokerClose();expect(()=>process.kill(boot[0].pid,0)).toThrow();
    }finally{
      if(old===undefined)delete process.env[key];else process.env[key]=old;
      try{await appClose?.();}finally{try{await brokerClose?.();}finally{db?.close();await pg?.close();}}
    }
  });
});

it.skipIf(skip).each(['never','crash'])('does not relaunch a broker or repeat an uncertain start after %s',async cause=>{
  await withFixture(async f=>{
    const broker=await startHostedDriverBroker(f.init,2200);
    try{
      const runId=randomUUID(),request={runId,prompt:cause,idempotencyKey:runId+':start'},who={tenant:'fixture',actor:'owner'};
      await expect(broker.driver.start(request,who)).rejects.toThrow('扩展加载或注册失败');
      await expect(broker.driver.lookup!(request.idempotencyKey)).rejects.toThrow();
      await expect(broker.driver.start(request,who)).rejects.toThrow();
      await broker.close();
      const rows=await f.rows();expect(rows.map(x=>x.name)).toEqual(['module','setup','start']);
      expect(()=>process.kill(rows[0].pid,0)).toThrow();
    }finally{await broker.close();}
  });
});

it.skipIf(skip)('rejects a noncanonical handle rather than changing its identity',async()=>{
  await withFixture(async f=>{
    const broker=await startHostedDriverBroker(f.init);
    try{
      const runId=randomUUID();
      await expect(broker.driver.start({runId,prompt:'bad-handle',idempotencyKey:runId+':start'},{tenant:'fixture',actor:'owner'}))
        .rejects.toThrow('扩展加载或注册失败');
      expect((await f.rows()).filter(x=>x.name==='start')).toHaveLength(1);
    }finally{await broker.close();}
  });
});
