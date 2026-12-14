import {createLocalAcpWorker} from '../../apps/server/src/runtime/local-acp-worker.ts';
import {acpRefusalSummary} from '../../packages/protocol/src/execution.ts';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {SqliteRuntimeFollowups} from '../../packages/db/src/runtime/followups.ts';
import {webActivityPage} from '../../packages/db/src/runtime/work-index.ts';
import {createRuntimeSessionMcp} from '../../apps/server/src/session/mcp.ts';
import type {Task} from '../../packages/db/src/runtime/types.ts';

const owner={tenant:'synthetic',actor:'owner'},driver='local-acp';
const registration={workspace:'project',configurationRevision:'a'.repeat(64)};
const root={workspace:'project',mode:'orchestrate' as const};
const message=()=>({channel:'web' as const,installation:'runtime',thread:'direct',messageId:randomUUID(),text:'synthetic objective'});
function fixture(){
  const db=new DatabaseSync(':memory:');
  let now=1000,current=true;
  const host={...registration,...owner,current:()=>current};
  const clock=()=>now;
  const ledger=new SqliteRuntimeLedger(db,clock,undefined,undefined,undefined,host);
  const followups=new SqliteRuntimeFollowups(db,ledger,clock);
  function approve(t:Task){
    const gate=t.approval!;
    return ledger.decideApproval(owner,t.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
  }
  const create=(ttl=900_000)=>ledger.receive(owner,message(),driver,ttl,root).task;
  function start(t=create()){
    approve(t);
    expect(ledger.beginForEnrollment(owner,t.id,registration)).toBe(true);
    return t;
  }
  function spend(t:Task,store=ledger){
    const a=t.approval!;
    return store.consumeLocalPrompt(owner,t.id,a.id,a.actionDigest,registration);
  }
  function attach(t=start()){
    expect(spend(t)).toBe(true);
    ledger.attach(owner,t.id,t.id);
    expect(ledger.sessionNode(owner,t.id)?.active).toBe(true);
    return t;
  }
  return {db,clock,host,ledger,followups,create,start,approve,attach,spend,tick:(elapsed:number)=>{now+=elapsed;},
    revoke:()=>{current=false;}};
}

it('requires a matching registered prompt once, including across an unconfigured runner or a reopened ledger',()=>{
  const f=fixture(),{ledger,db,host,clock}=f;
  try{
    const old=new SqliteRuntimeLedger(db,clock);
    const legacy=old.receive(owner,message(),driver,900_000,root).task;
    const t=f.create(),a=t.approval!;
    f.approve(t);
    expect(ledger.registrationUnavailable(owner,legacy.id)).toBe(true);
    expect(()=>f.approve(legacy)).toThrow();
    expect(old.begin(owner,t.id)).toBe(false);
    expect(db.prepare("UPDATE runtime_tasks SET state='submitting' WHERE id=?").run(t.id).changes).toBe(0);
    const moved=new SqliteRuntimeLedger(db,clock,undefined,undefined,undefined,{...host,configurationRevision:'b'.repeat(64)});
    expect(moved.due(driver)).toEqual([]);
    expect(moved.beginForEnrollment(owner,t.id,registration)).toBe(false);
    expect(ledger.beginForEnrollment(owner,t.id,registration)).toBe(true);
    ledger.attach(owner,t.id,'premature');
    expect(ledger.get(owner,t.id)?.externalId).toBeNull();
    expect(f.spend(t,moved)).toBe(false);
    expect(f.spend(t,old)).toBe(false);
    expect(ledger.consumeLocalPrompt({...owner,actor:'another'},t.id,a.id,a.actionDigest,registration)).toBe(false);
    expect(ledger.consumeLocalPrompt(owner,t.id,a.id,'b'.repeat(64),registration)).toBe(false);
    expect(f.spend(t)).toBe(true);
    const next=new SqliteRuntimeLedger(db,clock,undefined,undefined,undefined,host);
    expect(f.spend(t,next)).toBe(false);
    expect(next.refuseLocalPrompt(owner,t.id,a.id,a.actionDigest)).toBe(false);
    expect(next.get(owner,t.id)?.state).toBe('submitting');
  }finally{db.close();}
});
it.each(['resolution','expired','cancel','spent','live'] as const)(
  'settles only a registered unspent prompt after %s and never relaunches an abandoned request',async kind=>{
    const f=fixture(),{ledger,db}=f;
    const t=f.create(60_000);
    let launches=0;
    const local=createLocalAcpWorker(ledger,driver,{selectedEnrollment:registration,onText:()=>{},
      bind:async()=>{++launches;throw Error('private test failure');}},f.clock);
    try{
      if(kind==='resolution')f.approve(t);
      else f.start(t);
      if(kind==='spent')expect(f.spend(t)).toBe(true);
      if(kind==='cancel')ledger.flagCancel(owner,t.id);
      if(kind==='expired'||kind==='spent')f.tick(60_000);
      const state=kind==='live'||kind==='spent'?'submitting':kind==='cancel'?'cancelled':'failed';
      const expected={state,externalId:null,summary:state==='failed'?acpRefusalSummary(kind==='expired'?'expired':'connection'):null};
      expect(await local.worker.tick(owner,t.id)).toMatchObject(expected);
      expect(await local.worker.tick(owner,t.id)).toMatchObject(expected);
      expect(launches).toBe(Number(kind==='resolution'));
      expect(f.spend(t)).toBe(kind==='live');
    }finally{await local.close();db.close();}
  });
it('does not spend all driver capacity on terminal registration lookup failures',async()=>{
  const f=fixture(),{ledger,db}=f;
  const local=createLocalAcpWorker(ledger,driver,{selectedEnrollment:registration,onText:()=>{},
    bind:async()=>{throw Error('private lookup failure');}},f.clock);
  try{
    for(let i=0;i<260;i++){
      const task=f.create();
      f.approve(task);
      expect(await local.worker.tick(owner,task.id)).toMatchObject({state:'failed',externalId:null});
    }
    expect(local.acceptsNewRun()).toBe(true);
    expect(ledger.due(driver)).toEqual([]);
  }finally{await local.close();db.close();}
},15000);
it.each(['cancel','expire','replace','change-source','change-deadline','change-text'] as const)(
  'denies an ordinary prompt at the last guard after %s',kind=>{
    const f=fixture(),{ledger,db}=f;
    try{
      const t=f.start(),gate=t.approval!;
      if(kind==='cancel')ledger.flagCancel(owner,t.id);
      if(kind==='expire')f.tick(900_000);
      if(kind==='replace')f.revoke();
      if(kind==='change-source')db.prepare('UPDATE runtime_tasks SET thread=? WHERE id=?').run('another',t.id);
      if(kind==='change-deadline')db.prepare('UPDATE runtime_approvals SET expires_at=expires_at+10 WHERE task_id=?').run(t.id);
      if(kind==='change-text')db.prepare("UPDATE runtime_tasks SET text='changed' WHERE id=?").run(t.id);
      expect(f.spend(t)).toBe(false);
      expect(ledger.refuseLocalPrompt(owner,t.id,gate.id,gate.actionDigest)).toBe(true);
      expect(ledger.get(owner,t.id)?.state).toBe(kind==='cancel'?'cancelled':'failed');
      expect(ledger.due(driver)).toEqual([]);
    }finally{db.close();}
  });
it('groups routine Worker progress under its parent while preserving each actionable child',()=>{
  const f=fixture(),{ledger,db}=f;
  try{
    const t=f.attach();
    const child=()=>ledger.spawnSession(owner,t.id,randomUUID(),'child')!.task;
    const running=f.attach(f.start(child())),waiting=child();
    const page=(lane:'attention'|'running'|'history',reads:string[]=[])=>webActivityPage(
      db,owner,driver,registration.workspace,lane,f.clock(),reads,undefined,true).items;
    expect(page('running').map(it=>it.id)).toEqual([t.id]);
    expect(page('attention')).toMatchObject([{id:waiting.id,child:true,attention:'task'}]);
    expect(page('attention',[running.id])).toMatchObject([
      {id:running.id,child:true,attention:'read'},{id:waiting.id,child:true,attention:'task'},
    ]);
    expect(page('attention')[0]).not.toHaveProperty('title');
    const a=waiting.approval!;
    ledger.decideApproval(owner,waiting.id,{approvalId:a.id,actionDigest:a.actionDigest,decision:'reject'});
    expect(page('history')).toEqual([]);
    expect(page('attention')).toEqual([]);
    expect(ledger.sessionTree(owner,t.id)?.find(n=>n.id===waiting.id)?.state).toBe('cancelled');
    expect(ledger.get(owner,t.id)?.state).toBe('running');
  }finally{db.close();}
});
it('revokes descendants when a final receipt commits, before the next poll projects the parent state',()=>{
  const f=fixture(),{ledger,db}=f;
  try{
    const t=f.attach();
    const child=()=>ledger.spawnSession(owner,t.id,randomUUID(),'child')!.task;
    const launched=f.attach(f.start(child())),admitting=f.start(child()),queued=child();
    f.approve(queued);
    expect(ledger.recordFinal(owner,t.id,t.id,{state:'succeeded',summary:'finished'})).toBe(true);
    expect(ledger.get(owner,t.id)?.state).toBe('running');
    expect(ledger.sessionNode(owner,t.id)?.active).toBe(false);
    expect(ledger.spawnSession(owner,t.id,randomUUID(),'late')).toBeUndefined();
    expect(ledger.spawnSession(owner,launched.id,randomUUID(),'too late')).toBeUndefined();
    expect(f.spend(admitting)).toBe(false);
    expect(ledger.get(owner,launched.id)?.state).toBe('cancel_requested');
    expect(ledger.get(owner,queued.id)?.state).toBe('cancelled');
    expect(ledger.beginForEnrollment(owner,queued.id,registration)).toBe(false);
    expect(ledger.due(driver).some(item=>item.starts)).toBe(false);
    expect(ledger.applyFinal(owner,t.id)).toBe(true);
  }finally{db.close();}
});
it('accounts separately for claimed and unsent followups and refuses new offers after the matching receipt',()=>{
  const f=fixture(),{ledger,db,followups}=f;
  try{
    const t=f.attach();
    const offer=()=>followups.offer(owner,t.id,{mode:'queue',text:'note',requestId:randomUUID()})?.item;
    const first=offer()!,second=offer()!,third=offer()!;
    for(const item of [first,second])followups.decide(owner,t.id,item.id,item.digest,true);
    expect(followups.pendingIds(owner,[t.id])).toEqual(new Set([t.id]));
    expect(followups.pendingIds({...owner,actor:'other'},[t.id]).size).toBe(0);
    expect(followups.claim(owner,t.id,t.id)?.id).toBe(first.id);
    expect(followups.beforeSend(owner,t.id,t.id,first.id)).toBe('valid');
    expect(ledger.recordFinal(owner,t.id,t.id,{state:'succeeded',summary:'confirmed'})).toBe(true);
    expect(offer()).toBeUndefined();
    expect(followups.decide(owner,t.id,third.id,third.digest,true)).toBeUndefined();
    expect(followups.pendingIds(owner,[t.id]).size).toBe(0);
    expect(followups.unsent(owner,t.id)).toBe(2);
    expect(ledger.applyFinal(owner,t.id)).toBe(true);
    expect(followups.list(owner,t.id)?.map(item=>item.state)).toEqual(['uncertain','not_sent','not_sent']);
    expect(followups.unsent({...owner,tenant:'another'},t.id)).toBe(0);
  }finally{db.close();}
});
it('rotates the recovery lane without losing expiry or start capacity and skips unconfirmed plans before LIMIT',()=>{
  const f=fixture(),{ledger,db}=f;
  try{
    const ids=Array.from({length:35},()=>f.attach().id);
    for(let i=0;i<24;i++){
      const task=f.create(i===0?10:90_000);
      const step={id:randomUUID(),text:'hold',enabled:true};
      ledger.savePlan(owner,task.id,0,[step]);
      f.approve(task);
    }
    const ready=f.create(100_000);
    f.approve(ready);
    f.tick(10);
    const seen=new Set<string>();
    for(let i=0;i<3;i++){
      const jobs=ledger.due(driver,16,true,registration);
      expect(jobs).toHaveLength(16);
      expect(jobs.filter(j=>j.starts).map(j=>j.id)).toEqual([ready.id]);
      expect(jobs.filter(j=>!j.starts&&!ids.includes(j.id))).toHaveLength(1);
      jobs.filter(j=>ids.includes(j.id)).forEach(j=>{seen.add(j.id);ledger.clearRecovery(owner,j.id);});
    }
    expect(seen.size).toBe(35);
    const expired=ledger.due(driver,16,false).find(j=>!ids.includes(j.id))!;
    expect(ledger.beginForEnrollment(owner,expired.id,registration)).toBe(false);
    expect(ledger.get(owner,expired.id)?.approval?.state).toBe('expired');
    expect(ledger.due(driver,16,false).every(j=>ids.includes(j.id))).toBe(true);
    const all=webActivityPage(db,owner,driver,registration.workspace,'attention',f.clock(),[]);
    expect(all.items.filter(row=>row.attention==='plan')).toHaveLength(23);
  }finally{db.close();}
});
it.each(['work-v1','work-v2'])('upgrades a populated %s index in place and keeps its scopes and approvals on reopen',version=>{
  const f=fixture(),{db,clock,host}=f;
  try{
    const first=f.create(),other=f.create();
    db.prepare('UPDATE runtime_session_nodes SET workspace=? WHERE task_id=?').run('elsewhere',other.id);
    // Reproduce the previous projection over real tasks in this :memory:
    // fixture. An old trigger must also be replaced during the upgrade.
    for(const row of db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name GLOB 'runtime_work_*'").all()){
      const name=String(row.name);
      expect(name).toMatch(/^runtime_work_[a-z_]+$/);
      db.exec('DROP TRIGGER '+name);
    }
    db.exec(`DROP INDEX runtime_work_scope;
      DROP INDEX runtime_work_owner;
      ALTER TABLE runtime_work_index DROP COLUMN source_key;
      CREATE TRIGGER runtime_work_approval AFTER UPDATE ON runtime_approvals
        BEGIN SELECT RAISE(ABORT,'old index'); END;`);
    db.prepare("UPDATE runtime_index_versions SET name=? WHERE name='work-v3'").run(version);
    if(version==='work-v1')db.exec(`ALTER TABLE runtime_work_index DROP COLUMN workspace;
      ALTER TABLE runtime_work_index DROP COLUMN web;`);
    else db.exec(`CREATE INDEX runtime_work_scope ON runtime_work_index(tenant,actor,driver_id,workspace,lane,expires_at DESC,task_id DESC);
      CREATE INDEX runtime_work_web ON runtime_work_index(tenant,actor,driver_id,workspace,lane,expires_at DESC,task_id DESC) WHERE web=1;`);
    const reopen=()=>new SqliteRuntimeLedger(db,clock,undefined,undefined,undefined,host);
    const before=reopen();
    expect(before.inbox(owner,driver).map(task=>task.id)).toEqual([first.id]);
    expect(before.get(owner,first.id)?.approval).toEqual(first.approval);
    f.approve(first);
    const after=reopen();
    expect(after.due(driver,16,true,host).filter(row=>row.starts).map(row=>row.id)).toEqual([first.id]);
    expect(webActivityPage(db,owner,driver,host.workspace,'running',clock(),[]).items.map(row=>row.id)).toEqual([first.id]);
    expect(webActivityPage(db,owner,driver,host.workspace,'attention',clock(),[]).items).toHaveLength(0);
    expect(db.prepare("SELECT count(*) AS n FROM runtime_work_index WHERE web=1").get()?.n).toBe(2);
    expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='runtime_work_web'").get()).toBeUndefined();
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  }finally{db.close();}
});
it('rolls back a half-built work index, including its version marker and views of pending approvals',()=>{
  const f=fixture(),{db,clock,host}=f;
  try{
    const first=f.create(),second=f.create();
    const reopen=()=>new SqliteRuntimeLedger(db,clock,undefined,undefined,undefined,host);
    const seen=()=>db.prepare('SELECT name FROM runtime_index_versions ORDER BY name').all().map(r=>r.name);
    const size=()=>db.prepare('SELECT count(*) AS n FROM runtime_work_index').get()?.n;
    db.exec(`DELETE FROM runtime_work_index;
      UPDATE runtime_index_versions SET name='work-v2' WHERE name='work-v3';
      CREATE TRIGGER stop_backfill BEFORE INSERT ON runtime_work_index
        WHEN EXISTS(SELECT 1 FROM runtime_work_index)
        BEGIN SELECT RAISE(ABORT,'interrupted projection'); END;`);
    expect(()=>reopen()).toThrow(/interrupted projection/);
    expect(seen()).toEqual(['work-v2']);
    expect(size()).toBe(0);
    expect(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('runtime_work_owner','runtime_work_scope')").get()?.n).toBe(2);
    db.exec('DROP TRIGGER stop_backfill');
    const next=reopen();
    expect(seen()).toEqual(['work-v2','work-v3']);
    expect(size()).toBe(2);
    for(const task of [first,second])expect(next.get(owner,task.id)?.approval).toEqual(task.approval);
    expect(next.due(driver,16,true,host)).toEqual([]);
  }finally{db.close();}
});
it('merges the latest channel ranges before limiting, ignoring an obsolete installation even when the index is stale',()=>{
  const {db,ledger,create,host}=fixture();
  try{
    const ids:string[]=[],web:string[]=[];
    for(let i=0;i<145;i++){
      const {id}=create(),channel=['web','slack','feishu','telegram'][i%4]!;
      ids.push(id);
      if(channel==='web')web.push(id);
      else db.prepare('UPDATE runtime_tasks SET channel=?,installation=? WHERE id=?').run(channel,'current',id);
    }
    const hidden=create(999_999);
    db.prepare("UPDATE runtime_tasks SET channel='slack',installation='old' WHERE id=?").run(hidden.id);
    db.prepare("UPDATE runtime_work_index SET source_key='slack:current' WHERE task_id=?").run(hidden.id);
    const current={slack:'current',feishu:'current',telegram:'current'};
    expect(ledger.inbox(owner,driver,current).map(it=>it.id)).toEqual(ids.sort().reverse().slice(0,64));
    expect(ledger.inbox(owner,driver).map(it=>it.id)).toEqual(web.sort().reverse());
    expect(ledger.inbox(owner,driver,{slack:'old'})[0]?.id).not.toBe(hidden.id);
    db.prepare("UPDATE runtime_work_index SET source_key='',web=1 WHERE task_id=?").run(hidden.id);
    expect(ledger.desktopActivity(owner,host.workspace,driver).map(it=>it.id)).toEqual(web);
    expect(ledger.inbox(owner,driver,current).map(it=>it.id)).toEqual(ids.slice(0,64));
    db.prepare("UPDATE runtime_tasks SET installation='current' WHERE id=?").run(hidden.id);
    expect(ledger.inbox(owner,driver,current)[0]?.id).toBe(hidden.id);
    expect(ledger.inbox(owner,driver,{telegram:'current'}).some(it=>it.id===hidden.id)).toBe(false);
  }finally{db.close();}
});
it('seeks tied activity pages by workspace, rechecking the authority even with a stale scope index',()=>{
  const f=fixture(),{db,clock,host,ledger}=f;
  try{
    const visible=Array.from({length:82},()=>f.create().id).sort().reverse();
    const stale=f.create();
    db.prepare('UPDATE runtime_session_nodes SET workspace=? WHERE task_id=?').run('elsewhere',stale.id);
    expect(db.prepare('SELECT workspace FROM runtime_work_index WHERE task_id=?').get(stale.id)?.workspace).toBe('elsewhere');
    db.prepare('UPDATE runtime_work_index SET workspace=? WHERE task_id=?').run(host.workspace,stale.id);
    const page=(after?:Parameters<typeof webActivityPage>[7])=>webActivityPage(db,owner,driver,host.workspace,'attention',clock(),[],after);
    const first=page(),second=page(first.next),third=page(second.next);
    expect(first.items).toHaveLength(40);
    expect(second.items).toHaveLength(40);
    expect(third.items).toHaveLength(2);
    expect(third.next).toBeUndefined();
    expect([first,second,third].flatMap(value=>value.items.map(row=>row.id))).toEqual(visible);
    expect(ledger.inbox(owner,driver).some(row=>row.id===stale.id)).toBe(false);
    expect(ledger.sessionNode(owner,stale.id)?.workspace).toBe('elsewhere');
  }finally{db.close();}
});
it('prevents a client from self-renewing, while a trusted heartbeat can extend only a live lease until its ceiling',async()=>{
  const f=fixture(),{db,clock,ledger}=f;
  const mcp=createRuntimeSessionMcp(ledger,clock,undefined,{renewWhileRunning:true});
  try{
    const t=f.attach();
    const bind=()=>mcp.bind(owner,t.id,'http://127.0.0.1:18900')!.descriptor;
    const ping=(d:ReturnType<typeof bind>)=>mcp.app.request(d.url,{method:'POST',headers:{authorization:'Bearer '+d.bearer,
      'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',method:'ping',id:42})});
    const first=bind();
    f.tick(34_999);
    expect((await ping(first)).status).toBe(200);
    f.tick(1);mcp.renew();
    expect((await ping(first)).status).toBe(401);
    const second=bind();
    for(let i=0;i<59;i++){f.tick(30_000);mcp.renew();}
    expect((await ping(second)).status).toBe(200);
    f.tick(30_000);
    expect((await ping(second)).status).toBe(401);
    const last=bind();
    ledger.flagCancel(owner,t.id);
    expect((await ping(last)).status).toBe(401);
  }finally{mcp.close();db.close();}
});

it('joins reservations on shutdown and reports deferred faults without retrying a start',async()=>{
  const {localStartReservations}=await import('../../packages/core/src/session/scheduling.ts');
  const queue=localStartReservations(),end=Promise.withResolvers<void>();
  let events=0,faults=0,drained=false;
  const start=async()=>{events++;queue.reserved('one');await end.promise;throw Error('synthetic');};
  const failed=()=>{faults++;};
  await queue.run('one',start,failed);
  expect(queue.has('one')).toBe(true);
  await queue.run('one',start,failed);
  const drain=queue.drain().then(()=>{drained=true;});
  await queue.run('two',start,failed);
  expect(queue.available()).toBe(false);
  expect(drained).toBe(false);
  expect(events).toBe(1);
  end.resolve();
  await drain;
  expect(queue.has('one')).toBe(false);
  expect(faults).toBe(1);
  expect(drained).toBe(true);
});
