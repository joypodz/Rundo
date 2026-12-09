import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {eq} from 'drizzle-orm';
import {drizzle} from 'drizzle-orm/node-postgres';
import {migrate} from 'drizzle-orm/node-postgres/migrator';
import {Conflict,Ledger} from '../../../tests/helpers/server/data/index.ts';
import {importMockCoreTree,readMockCoreEvents,verifyMockCoreTree} from '../../../tests/helpers/server/data/core-mock-import.ts';
import {approvals,sessionEvents,sessions,users} from '../src/schema/core.ts';
import {proveNativeMockCoreSource} from './native-core-source.ts';

const usage='用法：node packages/db/proof/core-postgres.ts --isolated-synthetic [--backup-restore] [--postgres-source]（固定回环测试角色）';
const args=process.argv.slice(2);
if(args.length===1&&args[0]==='--help'){console.log(usage);process.exit(0);}
const modes=args.slice(1),backup=modes.includes('--backup-restore'),nativeSource=modes.includes('--postgres-source');
if(args[0]!=='--isolated-synthetic'||new Set(modes).size!==modes.length||
  modes.some(mode=>mode!=='--backup-restore'&&mode!=='--postgres-source')){console.error(usage);process.exit(2);}
const password=process.env.RUNDO_PG_PROOF_PASSWORD,port=Number(process.env.RUNDO_PG_PROOF_PORT);
if(!password||!/^[A-Za-z0-9_-]{24,128}$/.test(password)||!Number.isSafeInteger(port)||port<1025||port>65535){
  console.error('请先启动独立回环 PostgreSQL 17 测试实例，并提供一次性合成密码。');process.exit(2);
}
const credentials={host:'127.0.0.1',port,user:'rundo_proof',password};
const pg=requirePg();
function requirePg(){
  return createRequire(new URL('../../../apps/server/package.json',import.meta.url))('pg');
}
const connect=(database:string)=>new pg.Client({...credentials,database,application_name:'rundo-core-synthetic',
  connectionTimeoutMillis:3000,statement_timeout:5000});
const admin=connect('postgres');
const created:string[]=[];
const dir=await mkdtemp(join(tmpdir(),'rundo-core-synthetic-'));
const execute=promisify(execFile);
const migrations={migrationsFolder:fileURLToPath(new URL('../drizzle/core/',import.meta.url)),
  migrationsSchema:'rundo_core_v18_migrations'};
let stage='确认独立 PostgreSQL',result:{sessions:number;events:number;restored:boolean;postgresSource?:{sessions:number;events:number}}|undefined;

async function newDatabase(){
  const name='rundo_core_proof_'+randomBytes(12).toString('hex');
  // Only the process-generated identifier is interpolated. No supplied DB name is accepted.
  await admin.query('CREATE DATABASE '+name+' TEMPLATE template0');
  created.push(name);
  return name;
}
async function runPgTool(executable:'pg_dump'|'pg_restore',database:string,options:string[]){
  const toolEnv={PATH:process.env.PATH??'/usr/bin:/bin',HOME:dir,LANG:'C.UTF-8',PGPASSWORD:credentials.password};
  const version=await execute(executable,['--version'],{env:toolEnv,timeout:3000,maxBuffer:4096});
  assert.match(version.stdout,/\(PostgreSQL\) 17\./);
  await execute(executable,['--no-password','--host',credentials.host,'--port',String(port),
    '--username',credentials.user,'--dbname',database,...options],{env:toolEnv,timeout:15_000,maxBuffer:8192});
}
try{
  await admin.connect();
  const {rows:[engine]}=await admin.query(`SELECT current_setting('server_version_num')::int AS version,
    host(inet_server_addr()) AS host,current_user AS role,
    current_setting('unix_socket_directories') AS sockets,current_setting('password_encryption') AS algorithm`);
  assert.ok(engine&&engine.version>=170000&&engine.version<180000&&engine.host==='127.0.0.1'&&
    engine.role==='rundo_proof'&&engine.sockets===''&&engine.algorithm==='scram-sha-256');

  stage='隔离库迁移与重放';
  const name=await newDatabase(),target=connect(name),source=new Ledger(':memory:'),key=randomBytes(32);
  try{
    await target.connect();
    const db=drizzle(target);
    await target.query('CREATE TABLE public.proof_unrelated (sample text NOT NULL)');
    await target.query("INSERT INTO public.proof_unrelated VALUES ('unrelated fixture')");
    await migrate(db,migrations);
    await migrate(db,migrations);
    const log=await target.query('SELECT count(*)::int AS count FROM rundo_core_v18_migrations.__drizzle_migrations');
    assert.equal(log.rows[0].count,1);
    const preserved=await target.query('SELECT sample FROM public.proof_unrelated');
    assert.deepEqual(preserved.rows,[{sample:'unrelated fixture'}]);

    stage='合成导入与错误回滚';
    const who={tenant:'synthetic-only-tenant',actor:'synthetic-only-actor'},foreign={...who,actor:'synthetic-foreign-actor'};
    const input={channel:'web' as const,installation:'fixture',thread:'synthetic-unmapped-thread',
      messageId:randomUUID(),text:'synthetic-unmapped-prompt'};
    const root=source.receive(who,input,'preview-mock',60_000).task;
    const gate=root.approval!;
    source.decideApproval(who,root.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    source.begin(who,root.id);source.attach(who,root.id,randomUUID());
    const {id:child}=source.spawnChild(who,root.id,{requestId:randomUUID(),prompt:'synthetic-unmapped-child'},'preview-mock')!;
    const options={enabled:true as const,key},snapshot=source.mockCoreTreeSnapshot(who,root.id)!;
    assert.equal(snapshot.length,2);
    await target.query('ALTER TABLE rundo_core_v18.sessions ADD CONSTRAINT reject_fixture_child CHECK(depth=0)');
    try{
      await assert.rejects(importMockCoreTree(db,source,who,root.id,options));
      assert.deepEqual(await db.select().from(users),[]);
      assert.deepEqual(await db.select().from(sessions),[]);
      assert.deepEqual(await db.select().from(sessionEvents),[]);
    }finally{await target.query('ALTER TABLE rundo_core_v18.sessions DROP CONSTRAINT reject_fixture_child');}
    const imported=await importMockCoreTree(db,source,who,root.id,options);
    assert.ok(imported&&!imported.duplicate);
    assert.equal((await importMockCoreTree(db,source,who,root.id,options))?.duplicate,true);
    assert.equal(await importMockCoreTree(db,source,foreign,root.id,options),undefined);
    const expected={matched:true,sessions:2,events:imported.events};
    async function check(core:typeof db){
      assert.deepEqual(await verifyMockCoreTree(core,source,who,root.id,options),expected);
      assert.deepEqual(await readMockCoreEvents(core,who,imported!.rootSessionId,options),snapshot[0]!.events);
      assert.deepEqual(await readMockCoreEvents(core,foreign,imported!.rootSessionId,options),[]);
      const stored=await core.select().from(sessions);
      assert.equal(stored.find(row=>row.depth===1)?.parentSessionId,imported!.rootSessionId);
      assert.ok(stored.every(row=>row.mode==='readonly'));
      assert.deepEqual(await core.select().from(approvals),[]);
      const observed=JSON.stringify([stored,await core.select().from(users),await core.select().from(sessionEvents)]);
      for(const privateValue of [who.tenant,who.actor,root.id,child,input.thread,input.text,gate.id,gate.actionDigest])
        assert.ok(!observed.includes(privateValue));
    }
    await check(db);
    assert.deepEqual(source.mockCoreTreeSnapshot(who,root.id),snapshot);
    const [event]=await db.select().from(sessionEvents).where(eq(sessionEvents.sessionId,imported.rootSessionId)).limit(1);
    assert.ok(event);
    await db.update(sessionEvents).set({payload:{...event.payload,seq:Number(event.payload.seq)+1}})
      .where(eq(sessionEvents.id,event.id));
    await assert.rejects(verifyMockCoreTree(db,source,who,root.id,options),Conflict);
    await assert.rejects(importMockCoreTree(db,source,who,root.id,options),Conflict);
    await db.update(sessionEvents).set({payload:event.payload}).where(eq(sessionEvents.id,event.id));
    await check(db);

    if(backup){
      stage='仅合成 schema 备份与恢复';
      const archive=join(dir,'core-only.dump'),clone=await newDatabase(),restored=connect(clone);
      await runPgTool('pg_dump',name,['--format=custom','--schema=rundo_core_v18','--schema=rundo_core_v18_migrations',
        '--no-owner','--no-privileges','--file',archive]);
      await runPgTool('pg_restore',clone,['--single-transaction','--exit-on-error','--no-owner','--no-privileges',archive]);
      try{
        await restored.connect();
        const restoreDb=drizzle(restored);
        await check(restoreDb);
        await migrate(restoreDb,migrations);
        await check(restoreDb);
        const isolated=await restored.query("SELECT to_regclass('public.proof_unrelated') IS NULL AS absent");
        assert.equal(isolated.rows[0].absent,true);
      }finally{await restored.end();}
    }
    result={sessions:expected.sessions,events:expected.events,restored:backup};
    if(nativeSource){
      stage='PostgreSQL 源账本只读双对照';
      const sourceName=await newDatabase(),destinationName=await newDatabase();
      const writer=connect(sourceName),reader=connect(sourceName),destination=connect(destinationName);
      try{
        await writer.connect();await reader.connect();await destination.connect();
        const core=drizzle(destination);await migrate(core,migrations);
        result.postgresSource=await proveNativeMockCoreSource(writer,reader,core);
      }finally{
        await destination.end().catch(()=>{});await reader.end().catch(()=>{});await writer.end().catch(()=>{});
      }
    }
  }finally{
    key.fill(0);source.close();await target.end().catch(()=>{});
  }
}catch{
  console.error('Drizzle 合成 PostgreSQL 验收未通过：'+stage+'。未输出连接信息或合成数据。');
  process.exitCode=1;
}finally{
  for(const name of created.reverse())try{await admin.query('DROP DATABASE '+name);}
  catch{console.error('未能清理本轮创建的隔离库，请关闭一次性测试集群。');process.exitCode=1;}
  await admin.end().catch(()=>{});
  await rm(dir,{recursive:true,force:true});
}
if(result&&!process.exitCode)console.log(JSON.stringify({mockOnly:true,postgres:17,migrationReplay:true,...result}));
