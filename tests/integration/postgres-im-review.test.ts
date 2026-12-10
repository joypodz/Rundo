import {createRequire} from 'node:module';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {pgImAssociationReview,pgImReviewMigration,type ImReviewRegistration} from '../../packages/db/src/runtime/im-association.ts';
import {postgresRuntimeMigration,PostgresRuntimeRepository,type RuntimePostgres} from '../../packages/db/src/runtime/postgres.ts';
import type {Inbound,Principal} from '../../packages/protocol/src/channel/ingress.ts';

type Pg=RuntimePostgres&{exec(sql:string):Promise<unknown>;close():Promise<void>};
const {PGlite}=createRequire(new URL('../../packages/db/package.json',import.meta.url))('@electric-sql/pglite') as {PGlite:new(path?:string)=>Pg};
const reg={owner:{tenant:'tenant',actor:'owner'},workspace:'project',driverId:'local-acp',
  slack:{installation:'slack-live-team-app',room:'CHANNEL',revision:'a'.repeat(64)},
  feishu:{installation:'feishu-live-deployment',room:'oc_chat',revision:'b'.repeat(64)}} satisfies ImReviewRegistration;
const {owner}=reg;
type Port=ReturnType<ReturnType<typeof pgImAssociationReview>['attach']>;
const mark='[rundo-review ISSUE-42 fix cookie login refresh]\n';
function root(channel:'slack'|'feishu',n:number,text=mark+'private synthetic message'):Inbound{
  const src=reg[channel];return {channel,installation:src.installation,thread:src.room+':root'+n,messageId:'evt'+n,text};
}
async function receive(pg:Pg,ch:Port,event:Inbound,opt:{who?:Principal;signed?:Inbound;repeat?:boolean;workspace?:string;throw?:boolean}={}){
  const who=opt.who??owner;
  return pg.transaction(async tx=>{
    const ledger=new PostgresRuntimeRepository({query:tx.query.bind(tx),transaction:body=>body(tx)});
    const receipt=await ledger.receive(who,event,reg.driverId,900_000,{mode:'direct',workspace:opt.workspace??reg.workspace});
    await ch.recordFreshSignedRoot(tx,who,opt.signed??event,receipt);
    if(opt.repeat)await ch.recordFreshSignedRoot(tx,who,opt.signed??event,receipt);
    if(opt.throw)throw Error('rollback synthetic intake');
    return receipt;
  });
}
async function newPg(dir?:string){const pg=new PGlite(dir);await pg.exec(postgresRuntimeMigration);await pg.exec(pgImReviewMigration);return pg;}
const count=(db:Pg)=>db.query<{n:number}>('SELECT count(*)::int AS n FROM rundo_runtime_im_review_candidates').then(r=>r.rows[0]!.n);

it('shares a scoped, private candidate snapshot across repositories and reopen; competing roots fail closed',async()=>{
  const path=await mkdtemp(join(tmpdir(),'rundo-pg-im-review-'));
  let pg=await newPg(path);
  try{
    const left=pgImAssociationReview(pg,reg),right=pgImAssociationReview(pg,reg);
    expect(await left.activate(0)).toBe(1);expect(await right.activate(0)).toBeNull();
    const a=left.attach(1),b=right.attach(1);
    const [src,dst]=await Promise.all([receive(pg,a,root('slack',1),{repeat:true}),receive(pg,b,root('feishu',2))]);
    expect(await count(pg)).toBe(2);
    expect(await b.preview(owner,src.task.id)).toEqual({taskId:dst.task.id,channel:'feishu'});
    expect(await a.preview(owner,dst.task.id)).toEqual({taskId:src.task.id,channel:'slack'});
    expect(await a.preview({...owner,actor:'other'},src.task.id)).toBeNull();
    const persisted=JSON.stringify((await pg.query('SELECT * FROM rundo_runtime_im_review_candidates')).rows);
    for(const fragment of ['ISSUE-42','cookie','refresh','private synthetic message','slack-live'])expect(persisted).not.toContain(fragment);
    const ledger=new PostgresRuntimeRepository(pg);
    expect(await ledger.get(owner,src.task.id)).toEqual(src.task);expect(await ledger.get(owner,dst.task.id)).toEqual(dst.task);
    expect((await receive(pg,b,root('slack',1))).duplicate).toBe(true);expect(await count(pg)).toBe(2);
    await expect(receive(pg,b,root('feishu',3),{throw:true})).rejects.toThrow('rollback synthetic');
    expect(await count(pg)).toBe(2);
    await pg.close();pg=await newPg(path);
    const resumed=pgImAssociationReview(pg,reg).attach(1);
    expect(await resumed.preview(owner,src.task.id)).toEqual({taskId:dst.task.id,channel:'feishu'});
    const rival=await receive(pg,resumed,root('feishu',3));
    expect(await resumed.preview(owner,src.task.id)).toBeNull();
    const current=new PostgresRuntimeRepository(pg);
    await current.flagCancel(owner,rival.task.id);
    expect(await resumed.preview(owner,src.task.id)).toEqual({taskId:dst.task.id,channel:'feishu'});
    await pg.query('UPDATE rundo_runtime_im_review_candidates SET expires_at=0 WHERE task_id=$1',[dst.task.id]);
    expect(await resumed.preview(owner,src.task.id)).toBeNull();
  }finally{await pg.close();await rm(path,{recursive:true,force:true});}
},45_000);

it('requires the fresh exact receipt; a CAS rebind invalidates both sides including old instances and A-B-A replays',async()=>{
  const pg=await newPg();
  try{
    expect(()=>pgImAssociationReview(pg,{...reg,workspace:'default'})).toThrow();
    const v1=pgImAssociationReview(pg,reg),v2=pgImAssociationReview(pg,{...reg,feishu:{...reg.feishu,revision:'c'.repeat(64)}});
    await v1.activate(0);const a=v1.attach(1);
    await receive(pg,a,root('slack',1),{workspace:'another'});await receive(pg,a,root('feishu',2),{who:{...owner,tenant:'other'}});
    await receive(pg,a,root('slack',3),{signed:root('slack',3,mark+'not the sealed event')});
    await receive(pg,a,{...root('feishu',4),thread:'foreign-room:task'});await receive(pg,a,{...root('slack',5),installation:'other'});
    const event=root('slack',6);
    const late=await new PostgresRuntimeRepository(pg).receive(owner,event,reg.driverId,900_000,{mode:'direct',workspace:reg.workspace});
    await pg.transaction(tx=>a.recordFreshSignedRoot(tx,owner,event,late));
    expect(await count(pg)).toBe(0);
    const old=await receive(pg,a,root('slack',7));await receive(pg,a,root('feishu',8));
    expect(await a.preview(owner,old.task.id)).not.toBeNull();expect(await v2.attach(1).preview(owner,old.task.id)).toBeNull();
    expect(await v2.activate(1)).toBe(2);expect(await v1.activate(1)).toBeNull();
    await expect(receive(pg,a,root('slack',9))).rejects.toThrow('登记已失效');expect(await count(pg)).toBe(0);
    expect(await a.preview(owner,old.task.id)).toBeNull();expect(await v2.attach(2).preview(owner,old.task.id)).toBeNull();
    const fresh=await receive(pg,v2.attach(2),root('slack',10));await receive(pg,v2.attach(2),root('feishu',11));
    expect(await v2.attach(2).preview(owner,fresh.task.id)).not.toBeNull();
    expect(await v1.deactivate(2)).toBeNull();expect(await v2.deactivate(2)).toBe(3);
    expect(await v1.activate(3)).toBe(4);expect(await a.preview(owner,old.task.id)).toBeNull();
    expect(await v1.attach(4).preview(owner,old.task.id)).toBeNull();expect(await count(pg)).toBe(0);
  }finally{await pg.close();}
});

it('quarantines all suggestions on overflow, including roots omitted later in the blocked window',async()=>{
  const pg=await newPg();
  try{
    const c=pgImAssociationReview(pg,reg);await c.activate(0);
    const a=c.attach(1),b=pgImAssociationReview(pg,reg).attach(1);
    const src=await receive(pg,a,root('slack',1));await receive(pg,b,root('feishu',2));
    for(let i=3;i<=64;i++)await receive(pg,a,root('slack',i));
    expect(await count(pg)).toBe(64);
    expect(await b.preview(owner,src.task.id)).not.toBeNull();
    await receive(pg,b,root('slack',65));expect(await count(pg)).toBe(0);
    expect(await a.preview(owner,src.task.id)).toBeNull();
    // Emulate a nearly finished quarantine. One new omitted root must extend it a full TTL.
    await pg.exec('UPDATE rundo_runtime_im_review_scopes SET blocked_until=watermark+5000');
    await receive(pg,a,root('feishu',66));
    expect(await count(pg)).toBe(0);
    const window=await pg.query<{delta:number}>('SELECT (blocked_until-watermark)::int AS delta FROM rundo_runtime_im_review_scopes');
    expect(window.rows[0]?.delta).toBe(600_000);
    await pg.exec('UPDATE rundo_runtime_im_review_scopes SET blocked_until=0');
    const recovered=await receive(pg,b,root('slack',67));const fresh=await receive(pg,a,root('feishu',68));
    expect(await b.preview(owner,recovered.task.id)).toEqual({taskId:fresh.task.id,channel:'feishu'});
  }finally{await pg.close();}
},45_000);
