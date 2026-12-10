import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdtemp,realpath,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {PGlite} from '@electric-sql/pglite';
import {initLocalToken} from '@rundo/protocol/local-token';
import {SqliteRuntimeLedger} from '../src/runtime/ledger.ts';
import {PostgresRuntimeRepository,postgresRuntimeMigration} from '../src/runtime/postgres.ts';
import {createRuntimeApp} from '../../../apps/server/src/runtime/app.ts';
import {createPostgresRuntimeApp} from '../../../apps/server/src/runtime/postgres-app.ts';
import {enrollLocalRuntime} from '../../../apps/server/src/runtime/local-enrollment.ts';

for(const backend of ['sqlite','postgres'] as const)test(backend+' enrolled worker sends one selected prompt, not a default or a replay',async t=>{
  const cwd=await realpath(await mkdtemp(join(tmpdir(),'rundo-model-worker-'))),directory=join(cwd,'private');
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  await initLocalToken(directory);
  const db=backend==='sqlite'?new DatabaseSync(':memory:'):new PGlite();
  t.after(()=>db.close());
  if(db instanceof PGlite)await db.exec(postgresRuntimeMigration);
  const ledger=db instanceof PGlite?new PostgresRuntimeRepository(db):new SqliteRuntimeLedger(db);
  for(const mode of ['flow','removed','flow-wait','flow-lose-ack'] as const){
    const log=join(cwd,mode+'.jsonl'),lines=async()=>(await readFile(log,'utf8').catch(()=>'' )).trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
    const host=await enrollLocalRuntime({directory,owner:'owner',tenant:'fixture',port:0,agent:{
      workspace:'checkout',root:cwd,executable:await realpath(process.execPath),
      args:[fileURLToPath(new URL('../../../tests/helpers/acp-v2-selection-peer.mjs',import.meta.url)),mode,log],
    }});
    const {owner,ownerToken,selectedEnrollment,bind,reconcileResult}=host;
    const opts={owner,ownerToken,driverId:'local-acp',localExecutionAvailable:host.localExecutionAvailable,
      hooks:{selectedEnrollment,bind,reconcileResult,onText(){}}};
    const runtime=db instanceof PGlite?createPostgresRuntimeApp({...opts,store:db}):createRuntimeApp({...opts,db});
    try{
      const selection={v:1 as const,configurationRevision:selectedEnrollment.configurationRevision,
        model:{configId:'engine',value:'fixture/b'},effort:{configId:'depth',value:'heavy'}};
      const event={channel:'web' as const,installation:'runtime',thread:'direct',messageId:randomUUID(),text:'synthetic'};
      const opt={mode:'direct' as const,workspace:'checkout',acpSelection:selection};
      const {task}=await ledger.receive(owner,event,'local-acp',30_000,opt);
      const approve=async(id:string)=>{
        const gate=(await ledger.get(owner,id))!.approval!;
        await ledger.decideApproval(owner,id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
      };
      if(mode==='flow'){
        const stale=await ledger.receive(owner,{...event,messageId:randomUUID()},'local-acp',30_000,
          {...opt,acpSelection:{...selection,configurationRevision:'ff'.repeat(32)}});
        await approve(stale.task.id);await runtime.pump();
        assert.equal((await ledger.get(owner,stale.task.id))?.state,'queued');
        assert.deepEqual(await lines(),[]);
        // DB-only contract. The public route cannot accept untrusted model selectors yet.
        const r=await runtime.app.request('/v1/runtime/tasks',{method:'POST',
          headers:{authorization:'Bearer rundo-owner-'+ownerToken,'content-type':'application/json'},
          body:JSON.stringify({messageId:randomUUID(),text:'synthetic',acpSelection:selection})});
        assert.equal(r.status,400);
      }
      await approve(task.id);
      const run=runtime.pump();
      if(mode==='flow-wait'){
        for(let n=0;n<100&&!((await lines()).some(l=>l.configId==='depth'));n++)await pause(10);
        assert.equal((await lines()).some(l=>l.configId==='depth'),true);
        await ledger.flagCancel(owner,task.id);
        await writeFile(log+'.release','release');
      }
      await run;
      for(let n=0;n<40;n++){
        await runtime.pump();
        if(mode!=='flow'||(await ledger.get(owner,task.id))?.state==='succeeded')break;
        await pause(10);
      }
      const saved=await ledger.get(owner,task.id),frames=await lines(),prompts=frames.filter(f=>f.method==='session/prompt');
      assert.equal((await ledger.receive(owner,event,'local-acp',30_000,opt)).duplicate,true);
      assert.equal(await ledger.begin(owner,task.id),false);
      if(mode==='flow'||mode==='flow-lose-ack'){
        assert.equal(prompts.length,1);assert.deepEqual(prompts[0],{method:'session/prompt',sessionId:'fixture-owned-session',
          model:'fixture/b',effort:'heavy',key:task.id+':start'});
        assert.deepEqual(frames.filter(f=>f.method==='session/set_config_option').map(f=>f.configId),['engine','depth']);
      }else assert.equal(prompts.length,0);
      if(mode==='flow'){
        assert.equal(saved?.state,'succeeded');assert.ok(saved.externalId);
        assert.equal((await ledger.readOutput(owner,task.id,0))[0]?.text,'fixture selection accepted');
      }else if(mode==='flow-lose-ack'){assert.equal(saved?.state,'submitting');assert.equal(saved?.externalId,null);}
      else{assert.equal(saved?.state,mode==='flow-wait'?'cancelled':'failed');assert.equal(saved?.externalId,null);}
    }finally{await runtime.close();host.close();}
  }
});
