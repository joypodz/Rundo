import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdtemp,realpath,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {PGlite} from '@electric-sql/pglite';
import {initLocalToken} from '@rundo/protocol/local-token';
import {postgresRuntimeMigration} from '../src/runtime/postgres.ts';
import {createRuntimeApp} from '../../../apps/server/src/runtime/app.ts';
import {createPostgresRuntimeApp} from '../../../apps/server/src/runtime/postgres-app.ts';
import {enrollLocalRuntime} from '../../../apps/server/src/runtime/local-enrollment.ts';

for(const backend of ['sqlite','postgres'] as const)test(backend+' serves only an explicit read-only catalog, then pins a direct Web approval to a separate real SDK session',async t=>{
  const cwd=await realpath(await mkdtemp(join(tmpdir(),'rundo-catalog-'))),directory=join(cwd,'home');
  t.after(()=>rm(cwd,{recursive:true,force:true}));await initLocalToken(directory);
  const db=backend==='sqlite'?new DatabaseSync(':memory:'):new PGlite();t.after(()=>db.close());
  if(db instanceof PGlite)await db.exec(postgresRuntimeMigration);
  const base='/v1/runtime/tasks';
  for(const mode of ['api-flow','api-no-login']){
    const log=join(cwd,mode+'.jsonl'),lines=async()=>(await readFile(log,'utf8').catch(()=>'' )).trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));
    const host=await enrollLocalRuntime({directory,owner:'owner',tenant:'fixtures',port:0,agent:{workspace:'project',root:cwd,
      label:'Test ACP',executable:await realpath(process.execPath),
      args:[fileURLToPath(new URL('../../../tests/helpers/acp-v2-selection-peer.mjs',import.meta.url)),mode,log]}});
    const opts={owner:host.owner,ownerToken:host.ownerToken,driverId:'local-acp',localExecutionAvailable:host.localExecutionAvailable,
      acpOptionSource:host.acpOptionSource,agentReadiness:host.agentReadiness,
      hooks:{selectedEnrollment:host.selectedEnrollment,bind:host.bind,reconcileResult:host.reconcileResult,onText(){}}};
    const app=db instanceof PGlite?createPostgresRuntimeApp({...opts,store:db}):createRuntimeApp({...opts,db});
    const headers={authorization:'Bearer rundo-owner-'+host.ownerToken,'content-type':'application/json'};
    const post=(path:string,data:unknown,extra:Record<string,string>={})=>app.app.request(base+path,{method:'POST',headers:{...headers,...extra},body:JSON.stringify(data)});
    try{
      await app.app.request('/chat');
      assert.equal((await (await app.app.request(base+'/features',{headers})).json()).operatorSettings.acpModelSelection,true);
      assert.deepEqual(await lines(),[]);
      assert.equal((await post('/acp-options',{}, {authorization:'wrong'})).status,401);
      assert.equal((await post('/acp-options',{}, {origin:'https://foreign.invalid'})).status,403);
      assert.equal((await post('/acp-options',{prompt:'ignored'})).status,400);
      assert.deepEqual(await lines(),[]);
      assert.equal((await post('/agent-readiness',{})).status,200);
      assert.deepEqual((await lines()).map(x=>x.method),['initialize','auth/status']);
      const response=await post('/acp-options',{});
      if(mode==='api-no-login'){
        assert.equal(response.status,409);
        assert.deepEqual((await lines()).map(x=>x.method),['initialize','auth/status','initialize','auth/status']);
        continue;
      }
      assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
      const catalog=await response.json();
      assert.match(catalog.catalogId,/^[a-f0-9]{64}$/);assert.equal(catalog.agentLabel,'Test ACP');
      assert.deepEqual(catalog.models.map((x:{value:string})=>x.value),['fixture/a','fixture/b']);
      assert.deepEqual(catalog.effortModel,{configId:'engine',value:'fixture/a'});
      assert.deepEqual(catalog.efforts.map((x:{value:string})=>x.value),['light','regular']);
      assert.deepEqual((await lines()).map(x=>x.method),['initialize','auth/status','initialize','auth/status','session/new']);
      assert.equal((await lines()).at(-1).emptyMcp,true);
      const model={configId:'engine',value:'fixture/b'},choice={catalogId:catalog.catalogId,model};
      const request={messageId:randomUUID(),text:'synthetic',acpChoice:choice};
      for(const acpChoice of [{...choice,catalogId:'00'.repeat(32)},{...choice,model:{...model,value:'Worker B'}},
        {...choice,effort:{configId:'depth',value:'light'}}]){
        const r=await post('',{...request,acpChoice});assert.equal(r.status,409);
        assert.equal((await r.json()).code,'ACP_CHOICE_UNCONFIRMED');
      }
      assert.equal((await post('',request,{'sec-fetch-site':'cross-site'})).status,403);
      const received=await post('',request);assert.equal(received.status,201);
      const added=await received.json(),id=added.task.id;
      assert.equal((await post('',request)).status,200);
      assert.equal((await post('',{...request,messageId:randomUUID()})).status,409);
      assert.equal((await post('',{messageId:request.messageId,text:'synthetic'})).status,409);
      const detail=async()=>(await (await app.app.request(base+'/'+id,{headers})).json()).task;
      const task=await detail();
      assert.equal(task.approval.state,'pending');assert.equal((await lines()).filter(x=>x.method==='session/prompt').length,0);
      assert.deepEqual(task.acpSelection,{v:1,configurationRevision:host.selectedEnrollment.configurationRevision,model});
      assert.equal(JSON.stringify(task).includes(catalog.catalogId),false);
      assert.equal((await post('/'+id+'/approval',{decision:'approve',approvalId:task.approval.id,actionDigest:task.approval.actionDigest})).status,200);
      for(let i=0;i<100;i++){await app.pump();if((await detail()).state==='succeeded')break;await pause(10);}
      assert.equal((await detail()).state,'succeeded');
      const events=await lines(),prompts=events.filter(x=>x.method==='session/prompt');
      assert.equal(events.filter(x=>x.method==='session/new').length,2);
      assert.deepEqual(events.filter(x=>x.method==='session/set_config_option').map(x=>x.configId),['engine']);
      assert.deepEqual(prompts,[{method:'session/prompt',sessionId:'fixture-owned-session',model:'fixture/b',effort:'light',key:id+':start'}]);
    }finally{await app.close();host.close();}
  }
});
