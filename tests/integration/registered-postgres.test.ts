import {createHash,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {directoryLab,localOwner as owner,origin,routes} from '../helpers/runtime-proof/directory.ts';
import {createPostgresRuntimeApp} from '../../apps/server/src/runtime/postgres-app.ts';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';
import {postgresRuntimeMigration,PostgresRuntimeRepository,type RuntimePostgres} from '../../packages/db/src/runtime/postgres.ts';
import {postgresOperatorControls} from '../../apps/server/src/runtime/operator-controls.ts';

type Pg=RuntimePostgres&{exec(sql:string):Promise<unknown>;close():Promise<void>};
const {PGlite}=createRequire(new URL('../../packages/db/package.json',import.meta.url))('@electric-sql/pglite') as {PGlite:new()=>Pg};
const driver='local-acp',registration={workspace:'project',configurationRevision:'a'.repeat(64)};
const source=()=>({channel:'web' as const,installation:'runtime',thread:'direct',messageId:randomUUID(),text:'synthetic'});
it('PostgreSQL applies the registered grant to the first prompt, including controls and pre-ack evidence',async()=>{
  const db=new PGlite();
  let now=2000;
  const host={...registration,...owner,current:()=>true},clock=()=>now;
  const repo=(revision=registration.configurationRevision,workspace=registration.workspace)=>
    new PostgresRuntimeRepository(db,clock,undefined,{...host,workspace,configurationRevision:revision});
  const store=repo(),other=repo('b'.repeat(64)),moved=repo('c'.repeat(64),'elsewhere');
  async function ready(){
    const msg=source(),{task:t}=await store.receive(owner,msg,driver,5000);
    const gate=t.approval;
    const allow={approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve' as const};
    await expect(other.decideApproval(owner,t.id,allow)).rejects.toThrow();
    await store.decideApproval(owner,t.id,allow);
    return {id:t.id,gate,messageId:msg.messageId,
      admit:(ledger=store)=>ledger.consumeLocalPrompt(owner,t.id,gate.id,gate.actionDigest,registration),
      refuse:()=>store.refuseLocalPrompt(owner,t.id,gate.id,gate.actionDigest)};
  }
  try{
    await db.exec(postgresRuntimeMigration);
    await db.exec(postgresRuntimeMigration);
    const first=await ready();
    // Restore the previous activity-only projection in this disposable
    // database. Upgrade must backfill the existing pin without granting it.
    await db.exec('ALTER TABLE rundo_runtime_work_index DROP COLUMN revision');
    await db.exec(postgresRuntimeMigration);
    expect((await db.query('SELECT revision FROM rundo_runtime_work_index WHERE task_id=$1',[first.id])).rows)
      .toEqual([{revision:host.configurationRevision}]);
    await db.query("UPDATE rundo_runtime_work_index SET revision=repeat('b',64) WHERE task_id=$1",[first.id]);
    expect(await other.due(driver)).toEqual([]);
    expect(await other.beginForEnrollment(owner,first.id,{...registration,configurationRevision:'b'.repeat(64)})).toBe(false);
    await db.query('UPDATE rundo_runtime_local_prompts SET revision=revision WHERE task_id=$1',[first.id]);
    expect(await store.webReceipt(owner,first.messageId,driver)).toBe(first.id);
    expect(await moved.webReceipt(owner,first.messageId,driver)).toBeUndefined();
    expect(await moved.inbox(owner,driver)).toEqual([]);
    expect(await other.due(driver)).toEqual([]);
    expect(await store.due(driver)).toEqual([{...owner,id:first.id,starts:1}]);
    expect(await new PostgresRuntimeRepository(db,clock).begin(owner,first.id)).toBe(false);
    expect(await other.beginForEnrollment(owner,first.id,registration)).toBe(false);
    expect((await db.query("UPDATE rundo_runtime_tasks SET state='submitting' WHERE id=$1 RETURNING id",[first.id])).rows).toEqual([]);
    expect(await store.beginForEnrollment(owner,first.id,registration)).toBe(true);
    await store.attach(owner,first.id,'no-prompt');
    expect((await store.get(owner,first.id))?.externalId).toBeNull();
    expect(await first.admit(other)).toBe(false);
    const results=await Promise.all([first.admit(),first.admit(repo())]);
    expect(results.sort()).toEqual([false,true]);
    expect(await first.refuse()).toBe(false);
    expect(await store.failUnsentAcpLogin(owner,first.id,first.gate.id,first.gate.actionDigest,null)).toBe(false);
    expect(await store.markOutputIncomplete(owner,first.id,'foreign')).toBe(true);
    await store.attach(owner,first.id,'original');
    expect(await store.outputIncomplete(owner,first.id)).toBe(false);
    expect(await store.appendOutput(owner,first.id,'original','m','文'.repeat(10666))).toBe(true);
    expect(await store.appendOutput(owner,first.id,'original','m','界')).toBe(false);
    expect(await store.appendOutput(owner,first.id,'original','m','x')).toBe(false);
    expect(await store.outputIncomplete(owner,first.id)).toBe(true);
    expect(await other.outputIncomplete({...owner,actor:'other'},first.id)).toBe(false);
    const controls=postgresOperatorControls(db);
    for(const kind of ['cancel','expiry','pause']){
      const pending=await ready();
      expect(await store.beginForEnrollment(owner,pending.id,registration)).toBe(true);
      if(kind==='cancel')await store.flagCancel(owner,pending.id);
      if(kind==='expiry')now+=5000;
      if(kind==='pause')expect((await controls.save(owner,{revision:0,pauseStarts:true,pausedChannels:[]}))?.revision).toBe(1);
      expect(await pending.admit()).toBe(false);
      expect(await pending.refuse()).toBe(true);
      expect((await store.get(owner,pending.id))?.state).toBe(kind==='cancel'?'cancelled':'failed');
    }
  }finally{await db.close();}
});
it('rotates PostgreSQL recovery polls with independent expiry and available start slots',async()=>{
  let now=2000;
  const db=new PGlite(),store=new PostgresRuntimeRepository(db,()=>now);
  const add=async(ttl=900_000)=>{
    const {task}=await store.receive(owner,source(),driver,ttl);
    await store.decideApproval(owner,task.id,{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'});
    return task.id;
  };
  try{
    await db.exec(postgresRuntimeMigration);
    const live=new Set<string>();
    for(let i=0;i<7;++i){
      const id=await add();
      expect(await store.begin(owner,id)).toBe(true);
      await store.attach(owner,id,'remote-'+i);
      live.add(id);
    }
    const expired=await add(1000),ready=await add();
    expect(await store.expireApproval(owner,expired)).toBe(false);
    now+=1000;
    const seen=new Set<string>();
    for(let i=0;i<4;++i){
      const jobs=await store.nextBatch(driver,4);
      expect(jobs.map(j=>j.id).slice(-2)).toEqual([expired,ready]);
      for(const job of jobs.slice(0,2))seen.add(job.id);
    }
    expect(seen).toEqual(live);
    const paused=await store.nextBatch(driver,4,false,{owner,localHandles:[]});
    expect(paused).toEqual([{...owner,id:expired,starts:0,expire:true}]);
    expect(await store.expireApproval({...owner,actor:'someone-else'},expired)).toBe(false);
    expect(await store.expireApproval(owner,expired)).toBe(true);
    expect(await store.expireApproval(owner,expired)).toBe(false);
    expect((await store.get(owner,expired))?.state).toBe('cancelled');
    expect((await store.get(owner,ready))?.state).toBe('queued');
  }finally{await db.close();}
},15000);
it('registered PostgreSQL Web entry runs one real synthetic stdio peer after the exact Web approval',async()=>{
  const db=new PGlite(),lab=await directoryLab();
  const {additionalAgents:_extra,...config}=lab.config;
  const host=await enrollLocalRuntime({...config,memories:true});
  try{
    await db.exec(postgresRuntimeMigration);
    const server=createPostgresRuntimeApp({store:db,owner,ownerToken:host.ownerToken,driverId:driver,
      acpOptionSource:host.acpOptionSource,localExecutionAvailable:host.localExecutionAvailable,memoryWorkspace:host.memoryWorkspace,
      hooks:{selectedEnrollment:host.selectedEnrollment,bind:host.bind,reconcileResult:host.reconcileResult,onText(){}}});
    const headers={authorization:'Bearer rundo-owner-'+host.ownerToken,origin,'content-type':'application/json'};
    const call=(path:string,body?:unknown)=>server.app.request(origin+routes+path,{headers,method:body?'POST':'GET',
      body:body?JSON.stringify(body):undefined});
    try{
      const manifest=JSON.parse(await readFile(new URL('../../examples/web-extensions/weekly-review.json',import.meta.url),'utf8'));
      const {revision}=await (await call('/extensions')).json();
      expect((await call('/extensions',{op:'install',manifest,revision})).status).toBe(200);
      const catalog=await (await call('/extensions')).json();
      expect(catalog.items).toHaveLength(2);
      const action={op:'invoke',id:manifest.id,action:'prepare',revision:catalog.revision};
      expect((await call('/extensions',{...action,revision})).status).toBe(409);
      expect((await (await call('/extensions',action)).json()).result.text).toContain('用三条要点');
      const id=manifest.id;
      expect(catalog.pages).toBeUndefined();
      const pin=await (await call('/extensions',{op:'pin',id,pinned:true,revision:catalog.revision})).json();
      expect(await (await call('/extensions')).json()).toMatchObject({revision:pin.revision,pages:[{id,title:manifest.title}]});
      const checked=[true,false,true,false];
      const check=await call('/extensions',{op:'check',id,checked,revision:pin.revision});
      expect(check.status).toBe(200);
      expect(await (await call('/extensions?id='+id)).json()).toMatchObject({page:{pinned:true,checked},revision:(await check.json()).revision});
      expect((await call('/extensions',{op:'pin',id,pinned:false,revision:pin.revision})).status).toBe(409);
      expect(await (await call('')).json()).toMatchObject({webExtensions:1,activityPages:1,activityInputs:false,items:[]});
      const request={messageId:randomUUID(),text:'synthetic'};
      const result=await call('',request);
      expect(result.status).toBe(201);
      const {task}=await result.json();
      const activity=async(lane:string,show=false)=>(await call('/activity?lane='+lane+(show?'&titles=1':''))).json();
      const hidden=await activity('attention');
      expect(hidden.items).toHaveLength(1);
      expect(hidden.items[0]).not.toHaveProperty('title');
      const shown=await activity('attention',true);
      expect(shown.items[0]).toMatchObject({id:task.id,title:'synthetic',attention:'task',createdAt:expect.any(Number)});
      expect(JSON.stringify(shown)).not.toMatch(/private/);
      expect((await call('/'+task.id)).status).toBe(200);
      expect((await (await call('')).json()).items).toHaveLength(1);
      expect(await server.pump()).toBe(0);
      expect(await lab.primary()).toEqual([]);
      expect((await call('/'+task.id+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'})).status).toBe(200);
      await vi.waitFor(async()=>{
        await server.pump();
        expect((await (await call('/'+task.id)).json()).task.state).toBe('succeeded');
      },{timeout:6000});
      expect((await call('',request)).status).toBe(200);
      expect((await activity('attention')).items).toHaveLength(0);
      expect((await activity('running')).items).toHaveLength(0);
      expect((await activity('history',true)).items[0]).toMatchObject({id:task.id,title:'synthetic',state:'succeeded'});
      const reply=await (await call('/'+task.id+'/output?after=0&review=1')).json();
      expect(reply.review).toMatchObject({through:1,revision:0,opinion:'unreviewed'});
      const decision={...reply.review,opinion:'accepted',textDigest:createHash('sha256').update('fixture selection accepted').digest('hex')};
      const review=(body:unknown)=>call('/'+task.id+'/reply-review',body);
      expect((await review({...decision,textDigest:'0'.repeat(64)})).status).toBe(409);
      const votes=await Promise.all([review(decision),review({...decision,opinion:'needs_changes'})]);
      expect(votes.map(r=>r.status).sort()).toEqual([200,409]);
      expect((await (await call('/'+task.id+'/output?after=1&review=1')).json()).review.revision).toBe(1);
      expect((await call('/memories',{body:'private project rule'})).status).toBe(201);
      const draft=await call('',{messageId:randomUUID(),text:'项目 🚲\nprivate second line'});
      expect(draft.status).toBe(201);
      const visible=await activity('attention',true);
      expect(visible.items).toHaveLength(1);
      expect(visible.items[0]).toMatchObject({title:'项目 🚲',attention:'task'});
      expect(JSON.stringify(visible)).not.toMatch(/private/);
      expect((await lab.primary()).filter(f=>f.method==='session/prompt')).toHaveLength(1);
    }finally{await server.close();}
  }finally{host.close();await db.close();await lab.close();}
});

it('a failed output commit blocks new work, preserves scoped reads and still delivers a stop to a different live handle',async()=>{
  const db=new PGlite(),lab=await directoryLab();
  const {additionalAgents:_extra,...config}=lab.config;
  const peer=fileURLToPath(new URL('../helpers/runtime-proof/hold-peer.mjs',import.meta.url));
  const host=await enrollLocalRuntime({...config,agent:{...config.agent,args:[peer,lab.dir]}});
  try{
    await db.exec(postgresRuntimeMigration);
    const server=createPostgresRuntimeApp({store:db,owner,ownerToken:host.ownerToken,driverId:driver,
      acpOptionSource:host.acpOptionSource,localExecutionAvailable:host.localExecutionAvailable,
      hooks:{selectedEnrollment:host.selectedEnrollment,bind:host.bind,reconcileResult:host.reconcileResult,onText(){}}});
    const headers={authorization:'Bearer rundo-owner-'+host.ownerToken,origin,'content-type':'application/json'};
    const call=(path:string,body?:unknown)=>server.app.request(origin+routes+path,{headers,method:body?'POST':'GET',
      body:body?JSON.stringify(body):undefined});
    const enqueue=async(text:string)=>{
      const {task}=await (await call('',{messageId:randomUUID(),text})).json();
      expect((await call('/'+task.id+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'})).status).toBe(200);
      return task.id as string;
    };
    try{
      const stopped=await enqueue('A');
      await server.pump();
      await vi.waitFor(async()=>expect((await (await call('/'+stopped+'/output?after=0')).json()).chunks).toHaveLength(1),{timeout:4000});
      const lost=await enqueue('B');
      // Fail an actual database write, without changing driver behavior.
      await db.exec(`CREATE FUNCTION fail_one_write() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'synthetic output fault'; END; $$ LANGUAGE plpgsql;
        CREATE TRIGGER fail_one BEFORE INSERT ON rundo_runtime_output FOR EACH ROW
        WHEN (NEW.task_id='${lost}') EXECUTE FUNCTION fail_one_write();`);
      await server.pump();
      await vi.waitFor(async()=>expect((await server.app.request(origin+'/healthz')).status).toBe(503),{timeout:4000});
      expect((await call('',{messageId:randomUUID(),text:'C'})).status).toBe(503);
      expect((await call('/'+lost+'/approval',{})).status).toBe(503);
      expect((await call('/'+lost+'/reply-review',{})).status).toBe(503);
      expect((await server.app.request(origin+routes+'/'+stopped+'/cancel',{method:'POST'})).status).toBe(401);
      expect((await call('/'+stopped+'/cancel',{})).status).toBe(200);
      expect(await (await call('')).json()).toMatchObject({receiptFault:true});
      expect((await call('/'+lost+'/status')).status).toBe(200);
      expect((await call('/'+lost+'/output?after=0')).status).toBe(503);
      await vi.waitFor(async()=>{
        expect((await (await call('/'+stopped+'/status')).json()).task.state).toBe('cancelled');
      },{timeout:4000});
      expect((await (await call('/'+lost+'/status')).json()).task.state).not.toBe('succeeded');
      expect(await server.pump()).toBe(0);
      const wire=await readFile(lab.dir+'/wire','utf8');
      expect(wire.split('cancel-A')).toHaveLength(2);
      expect(wire.split('prompt-')).toHaveLength(3);
      expect(wire).not.toContain('prompt-C');
    }finally{await server.close();}
  }finally{host.close();await db.close();await lab.close();}
},15000);
