import {PgImReviewConfig,provisionPgImReview} from './gateway/postgres-im-review.ts';
import {loadLocalRuntimeConfig} from '@rundo/protocol/runtime-config-file';
import {productionRedisWakeConfig} from './bus/wake-config.ts';
import type {WorkerWakeBus} from '@rundo/core';
import {enrollHostedPluginRuntime} from './runtime/hosted-plugin-enrollment.ts';
import {inspectPluginInventory} from './runtime/plugin-inventory.ts';
import {z} from 'zod';
import type {Queryable} from '@rundo/db/postgres-outbox';
import {postgresStatusDeliveryMigration} from '@rundo/db/runtime-status-delivery';
import {postgresTunnelMigration} from '@rundo/db/postgres-tunnel-store';
import {postgresArtifactsMigration} from '@rundo/db/postgres-runtime-artifacts';
import {pgImReviewMigration,postgresRuntimeMigration,type RuntimePostgres} from '@rundo/db/postgres-runtime';
import {enrollLocalRuntime} from './runtime/local-enrollment.ts';
import {readConfig} from './runtime/config-file.ts';
import {startPostgresWake} from './bus/postgres-wake.ts';
import {openPostgresPool} from './storage/postgres-pool.ts';
import {createPostgresRuntimeApp} from './runtime/postgres-app.ts';
import {listenRuntimeLoopback} from './runtime/loopback.ts';
import {parseRuntimeEnvironment,PostgresConnectionUrl} from '@rundo/protocol/runtime-environment';
import {applyRuntimeEnvironment} from './runtime/environment-overlay.ts';

const config=z.strictObject({local:z.unknown(),postgres:z.strictObject({
  schema:z.string().regex(/^rundo_[a-z0-9_]{1,39}$/),imAssociation:PgImReviewConfig.optional(),url:z.string().max(2048).optional(),
})});

const port=(connection:Queryable)=>({
  async query<T>(sql:string,parameters:unknown[]=[]) {
    const result=await connection.query<Record<string,unknown>>(sql,parameters);
    return {rows:result.rows as T[]};
  },
});

async function run(path:string,hosted:boolean){
  const {env}=await loadLocalRuntimeConfig();
  const redis=productionRedisWakeConfig(env);
  const environment=parseRuntimeEnvironment(env);
  const {local,postgres}=config.parse(await readConfig(path));
  if(hosted&&postgres.imAssociation)throw Error('跨 IM 候选仅供已登记本机运行端');
  const url=PostgresConnectionUrl.parse(environment.dbUrl??postgres.url);
  const localConfig=applyRuntimeEnvironment(local,environment);
  const selection=hosted?
    {type:'hosted' as const,runtime:await enrollHostedPluginRuntime(localConfig,env)}:
    {type:'local' as const,runtime:await enrollLocalRuntime(localConfig),plugins:await inspectPluginInventory(env)};
  // Explicitly reject rather than silently downgrading features in this adapter.
  const enrolled=selection.type==='local'?selection.runtime:undefined;
  if(enrolled?.handoffTarget?.manual?.recordRateLimitConsent)throw Error('备用同意单据仅供本机 SQLite，不能启用自动接班');
  if(enrolled?.orchestration)
    throw Error('此 PostgreSQL 入口不支持会话编排');
  const pool=await Promise.resolve().then(()=>openPostgresPool({kind:'postgres',schema:postgres.schema,url})).catch(async error=>{
    if(selection.type==='hosted')await selection.runtime.closeBroker();throw error;
  });
  let bus:WorkerWakeBus|undefined;
  let closeRuntime:(()=>Promise<void>)|undefined;
  let closeWake:(()=>Promise<void>)|undefined;
  let finish:()=>void=()=>{};
  const stopped=new Promise<void>(resolve=>{finish=resolve;});
  process.once('SIGTERM',finish);process.once('SIGINT',finish);
  try{
    await pool.query('CREATE SCHEMA IF NOT EXISTS '+postgres.schema,[]);
    await pool.query(postgresRuntimeMigration,[]);
    // Leave the base schema untouched when no shared review generation is configured.
    if(postgres.imAssociation&&enrolled)await pool.query(pgImReviewMigration,[]);
    if(enrolled?.deviceTunnel)await pool.query(postgresTunnelMigration,[]);
    if(enrolled?.readArtifact)await pool.query(postgresArtifactsMigration,[]);
    if(enrolled?.dingtalk||enrolled?.slack?.statusToken||enrolled?.feishu?.statusToken||enrolled?.telegram?.statusToken)
      await pool.query(postgresStatusDeliveryMigration,[]);
    const store:RuntimePostgres={
      ...port(pool),
      async transaction(body){
        const connection=await pool.connect();
        let healthy=false;
        try{
          await connection.query('BEGIN',[]);
          const value=await body(port(connection));
          await connection.query('COMMIT',[]);healthy=true;
          return value;
        }catch(error){
          try{await connection.query('ROLLBACK',[]);healthy=true;}catch{/* Quarantine isolated connection. */}
          throw error;
        }finally{connection.release(!healthy);}
      },
    };
    const imAssociationGeneration=postgres.imAssociation&&enrolled?
      await provisionPgImReview(store,{owner:enrolled.owner,driverId:'local-acp',source:enrolled.selectedEnrollment,
        slack:enrolled.slack,feishu:enrolled.feishu},postgres.imAssociation):undefined;
    if(redis)bus=(await import('./bus/redis-worker-wake.ts')).createProductionRedisWorkerWake(redis);
    const runtime=selection.type==='hosted'?createPostgresRuntimeApp({store,...selection.runtime,onCommittedWork:bus?.publish}):
      createPostgresRuntimeApp({store,imAssociationGeneration,onCommittedWork:bus?.publish,plugins:selection.plugins,owner:selection.runtime.owner,ownerToken:selection.runtime.ownerToken,agentReadiness:selection.runtime.agentReadiness,acpOptionSource:selection.runtime.acpOptionSource,rollback:selection.runtime.rollback,handoffSource:selection.runtime.handoffSource,handoffTarget:selection.runtime.handoffTarget,localExecutionAvailable:selection.runtime.localExecutionAvailable,driverId:'local-acp',
        readArtifact:selection.runtime.readArtifact,memoryWorkspace:selection.runtime.memoryWorkspace,enableReadReview:selection.runtime.allowRead,enableTunnel:selection.runtime.deviceTunnel,slack:selection.runtime.slack,
        dingtalk:selection.runtime.dingtalk,feishu:selection.runtime.feishu,telegram:selection.runtime.telegram,
        hooks:{selectedEnrollment:selection.runtime.selectedEnrollment,bind:selection.runtime.bind,exclusiveWorkspaceReady:selection.runtime.exclusiveWorkspaceReady,onText(){},reconcileResult:selection.runtime.reconcileResult}});
    closeRuntime=runtime.close;
    const listener=await listenRuntimeLoopback(runtime,selection.runtime.port,undefined,bus);
    closeRuntime=listener.close;
    if(!bus)closeWake=startPostgresWake(pool,postgres.schema,listener.wake);
    console.log(JSON.stringify({ready:true,url:listener.url,storage:'postgres'}));
    await stopped;
  }finally{
    process.off('SIGTERM',finish);process.off('SIGINT',finish);
    enrolled?.close();bus?.close();
    try{await closeWake?.();}finally{
      const closeBroker=selection.type==='hosted'?selection.runtime.closeBroker:undefined;
      try{await Promise.all([closeRuntime?.(),closeBroker?.()]);}finally{await pool.end();}
    }
  }
}

const [flag,path,...rest]=process.argv.slice(2);
if((flag!=='--config'&&flag!=='--plugin-config')||!path||rest.length){
  console.error('用法：node apps/server/src/production-postgres-cli.ts < --config | --plugin-config > <私有配置的规范绝对路径>');
  process.exitCode=1;
}else try{await run(path,flag==='--plugin-config');}catch{
  console.error('未能启动 PostgreSQL 生产运行端；未退回 SQLite。');
  process.exitCode=1;
}
