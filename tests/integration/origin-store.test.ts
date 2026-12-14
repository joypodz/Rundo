import {DatabaseSync} from 'node:sqlite';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {privateReplyText} from '../../packages/core/src/index.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {SqliteRuntimeFollowups} from '../../packages/db/src/runtime/followups.ts';
import {PostgresRuntimeRepository,postgresRuntimeMigration,type RuntimePostgres} from '../../packages/db/src/runtime/postgres.ts';
import {postgresOrigins,sqliteOrigins,type OriginScope,type OriginStore} from '../../packages/db/src/runtime/origins.ts';
import {pgStatusDelivery,postgresStatusDeliveryMigration,sqliteStatusDelivery} from '../../packages/db/src/runtime/status-delivery.ts';

const owner={actor:'owner',tenant:'fixture'},driver='local-acp',workspace='example';
const scope:OriginScope={owner,driver,workspace,bindings:{telegram:'1'.repeat(64)}};
const route={binding:scope.bindings.telegram!,audience:'direct' as const,mode:'answer' as const};
const source=()=>({channel:'telegram' as const,installation:'telegram-live-example',thread:'123:0:45',messageId:randomUUID(),text:'private input'});
type Pg=RuntimePostgres&{exec(sql:string):Promise<unknown>;close():Promise<void>};
const {PGlite}=createRequire(new URL('../../packages/db/package.json',import.meta.url))('@electric-sql/pglite') as {PGlite:new()=>Pg};
type Claim=NonNullable<Awaited<ReturnType<OriginStore['take']>>>;
function answer(claim:Claim){
  return privateReplyText(claim.route,claim.facts);
}

it.each(['sqlite','postgres'])('%s: original channel claim survives recovery, verifies visible frames, and fences parallel manual sends',async engine=>{
  const pg=engine==='postgres'?new PGlite():undefined;
  const sqlite=pg?undefined:new DatabaseSync(':memory:');
  const clock=()=>1000;
  try{
    if(pg)await pg.exec(postgresRuntimeMigration+postgresStatusDeliveryMigration);
    const db=pg?new PostgresRuntimeRepository(pg,clock):new SqliteRuntimeLedger(sqlite!,clock,{projectLocalFinal(){}});
    if(sqlite&&db instanceof SqliteRuntimeLedger)new SqliteRuntimeFollowups(sqlite,db,clock);
    const status=pg?pgStatusDelivery(pg):sqliteStatusDelivery(sqlite!);
    const store=(opts:Partial<OriginScope>={})=>pg?postgresOrigins(pg,{...scope,...opts}):sqliteOrigins(sqlite!,{...scope,...opts});
    const make=async(kind:'ok'|'truncated'|'failed'|'manual'|'rejected'|'legacy'|'pending'|'group'|'gap'='ok')=>{
      const request=source();
      const session={workspace,mode:'direct' as const,origin:kind==='legacy'?undefined:kind==='manual'?{...route,mode:'manual' as const}:
        kind==='group'?{...route,audience:'group' as const,mode:'status' as const}:route,
        ...(kind==='pending'?{intakeNotice:'accepted' as const}:{})};
      const {task}=await db.receive(owner,request,driver,900000,session);
      const duplicate=await db.receive(owner,request,driver,900000,{...session,origin:route});
      expect(duplicate.duplicate).toBe(true);
      const a=task.approval!;
      await db.decideApproval(owner,task.id,{approvalId:a.id,actionDigest:a.actionDigest,decision:kind==='rejected'?'reject':'approve'});
      if(kind==='rejected')return task;
      const run=randomUUID();
      expect(await db.begin(owner,task.id)).toBe(true);
      if(kind==='gap')await db.appendOutput(owner,task.id,'unmatched','first','wrong run');
      await db.attach(owner,task.id,run);
      await db.appendOutput(owner,task.id,run,'prior','progress');
      await db.appendOutput(owner,task.id,run,'reply','last');
      await db.appendOutput(owner,task.id,run,'reply',' message');
      if(kind==='truncated')await db.markOutputIncomplete(owner,task.id,run);
      const terminal={state:kind==='failed'?'failed' as const:'succeeded' as const,summary:'NOT A REPLY'};
      if(db instanceof SqliteRuntimeLedger)expect(db.recordFinal(owner,task.id,run,terminal)).toBe(true);
      else expect(await db.recordLocalFinal(owner,task.id,run,terminal)).toBe(true);
      return (await db.get(owner,task.id))!;
    };
    const ok=await make();
    expect((await store().page('history')).items.map(it=>it.id)).toEqual([ok.id]);
    for(const change of [{owner:{...owner,actor:'other'}},{owner:{...owner,tenant:'other'}},{driver:'other'},{workspace:'other'},
      {bindings:{telegram:'b'.repeat(64)}}]){
      expect(await store(change).take('telegram',1000)).toBeUndefined();
      expect((await store(change).page('history')).items).toEqual([]);
    }
    const contenders=await Promise.all([store().take('telegram',1000),store().take('telegram',1000)]);
    expect(contenders.filter(Boolean)).toHaveLength(1);
    const claim=contenders.find(Boolean)!;
    expect(answer(claim)).toBe('last message');
    expect(await status.view(owner,ok.id)).toBe('reserved');
    expect(await status.reserve(owner,ok)).toBe(false);
    expect(await store().take('telegram',1000)).toBeUndefined();
    await status.settle(owner,ok.id,'review');
    expect(await store().take('telegram',1000)).toBeUndefined();
    // Only the owner activity view includes unresolved delivery receipts.
    const reviewPage=await store().page('attention',undefined,'telegram',true);
    expect(reviewPage.items).toMatchObject([{id:ok.id,attention:'delivery',delivery:'review',state:'succeeded'}]);
    expect((await store().page('attention',{id:ok.id,created:1000},'telegram',true)).items).toEqual([]);
    expect((await store().page('history',undefined,'telegram',true)).items).toMatchObject([{id:ok.id,delivery:'review'}]);
    expect(await store().summary(undefined,true)).toEqual([{source:'telegram',audience:'direct',lane:'attention',count:1}]);
    expect(await store().summary()).toEqual([]);
    expect(await store().summary(ok.thread,true)).toEqual([]);
    expect((await store().page('attention')).items).toEqual([]);
    for(const change of [{owner:{...owner,actor:'other'}},{workspace:'elsewhere'},{bindings:{telegram:'b'.repeat(64)}}]){
      expect(await store(change).summary(undefined,true)).toEqual([]);
      expect((await store(change).page('attention',undefined,'telegram',true)).items).toEqual([]);
    }
    expect(JSON.stringify(reviewPage)).not.toMatch(/private input|last message|123:0:45|actionDigest|approvalId/);
    expect(await status.view(owner,ok.id)).toBe('review');
    expect(await store().hideReminder(ok.id,'dingtalk','direct',true)).toBe(false);
    expect(await store().hideReminder(ok.id,'telegram','group',true)).toBe(false);
    expect(await store({workspace:'other'}).hideReminder(ok.id,'telegram','direct',true)).toBe(false);
    expect(await store().hideReminder(ok.id,'telegram','direct',true)).toBe(true);
    expect(await store().summary(undefined,true)).toEqual([]);
    expect((await store().page('attention',undefined,'telegram',true)).items).toEqual([]);
    expect((await store().page('history',undefined,'telegram',true)).items).toMatchObject([
      {id:ok.id,delivery:'review',attention:null,reminderHidden:true},
    ]);
    expect(await store({bindings:{telegram:'c'.repeat(64)}}).hideReminder(ok.id,'telegram','direct',false)).toBe(false);
    expect((await store().detail(ok.id))?.reminderHidden).toBe(true);
    expect(await store().hideReminder(ok.id,'telegram','direct',false)).toBe(true);
    expect((await store().page('attention',undefined,'telegram',true)).items).toMatchObject([{id:ok.id,attention:'delivery'}]);
    expect(await status.view(owner,ok.id)).toBe('review');
    expect(await status.reserve(owner,ok)).toBe(false);
    expect(await store().take('telegram',1000)).toBeUndefined();
    const first=await make();
    expect(await status.reserve(owner,first)).toBe(true);
    expect(await store().hideReminder(first.id,'telegram','direct',true)).toBe(false);
    expect(await store().take('telegram',1000)).toBeUndefined();
    for(const kind of ['legacy','manual','rejected'] as const){
      const t=await make(kind);
      expect(await store().take('telegram',1000)).toBeUndefined();
      expect(await status.view(owner,t.id)).toBeUndefined();
    }
    for(const kind of ['truncated','failed','group','gap'] as const){
      const t=await make(kind);
      const next=await store().take('telegram',1000);
      expect(next?.task.id).toBe(t.id);
      expect(answer(next!)).toBeUndefined();
      if(kind!=='gap')expect(next?.facts.frames).toEqual([]);
      if(kind==='truncated')expect(next?.facts).toMatchObject({verified:true,complete:false,singleTurn:true});
    }
    const pending=await make('pending');
    expect(await store().take('telegram',1001)).toBeUndefined();
    expect((await store().take('telegram',301001))?.task.id).toBe(pending.id);
    const altered=await make();
    if(pg)await pg.query("UPDATE rundo_runtime_tasks SET thread='123:0:99' WHERE id=$1",[altered.id]);
    else sqlite!.prepare("UPDATE runtime_tasks SET thread='123:0:99' WHERE id=?").run(altered.id);
    expect(await store().take('telegram',1000)).toBeUndefined();
    expect(await store().detail(altered.id)).toBeUndefined();
    expect(await store().bound(altered)).toBe(false);
    expect(await store().bound(ok)).toBe(true);
    expect(await store().bound({...ok,thread:'123:0:99'})).toBe(false);
    expect(await store({bindings:{telegram:'c'.repeat(64)}}).bound(ok)).toBe(false);
    expect(await status.view(owner,altered.id)).toBe('review');
    expect(await store().summary()).toEqual([]);
    const active=await db.receive(owner,source(),driver,900000,{workspace,mode:'direct',origin:route});
    const approval=active.task.approval!,idActive=active.task.id;
    await db.decideApproval(owner,idActive,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});
    expect(await db.begin(owner,idActive)).toBe(true);
    await db.attach(owner,idActive,'review-run');
    const review=store({pending:()=>[randomUUID(),idActive]});
    expect(await store().summary()).toEqual([{source:'telegram',audience:'direct',lane:'running',count:1}]);
    expect(await review.summary()).toEqual([{source:'telegram',audience:'direct',lane:'attention',count:1}]);
    expect((await review.page('attention')).items.map(i=>i.id)).toEqual([idActive]);
    expect((await review.page('running')).items).toEqual([]);
    expect((await store({automatic:{telegram:'status'}}).detail(idActive))?.mode).toBe('status');
    expect((await store({automatic:{}}).detail(idActive))?.mode).toBe('manual');
    const batch=[];
    for(let i=0;i<43;i++){
      const {task}=await db.receive(owner,source(),driver,900000,{workspace,mode:'direct',origin:route});
      batch.push(task.id);
    }
    expect((await store().summary()).find(it=>it.lane==='attention')?.count).toBe(43);
    const page=await store().page('attention');
    const [created,id]=page.after!.split('.');
    const second=await store().page('attention',{created:Number(created),id});
    expect(page.items).toHaveLength(40);
    expect([...page.items,...second.items].map(i=>i.id).sort()).toEqual(batch.sort());
    expect(JSON.stringify(page)).not.toMatch(/private input|binding|seal|123:0:45|digest|messageId/);
  }finally{sqlite?.close();await pg?.close();}
});
