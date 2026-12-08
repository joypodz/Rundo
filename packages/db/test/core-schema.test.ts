import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {PGlite} from '@electric-sql/pglite';
import {drizzle} from 'drizzle-orm/pglite';
import {migrate} from 'drizzle-orm/pglite/migrator';
import * as schema from '../src/core-schema.ts';

const folder=fileURLToPath(new URL('../drizzle/core/',import.meta.url));
const code=(wanted:string)=>(error:unknown)=>error instanceof Error&&
  ((error as Error&{code?:string}).code===wanted||(error.cause as {code?:string}|undefined)?.code===wanted);

test('core migration replays once and leaves an unrelated preview table alone',async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  const db=drizzle(pg,{schema});
  await pg.exec("CREATE TABLE public.approvals (label text NOT NULL); INSERT INTO public.approvals VALUES ('preview fixture');");
  const options={migrationsFolder:folder,migrationsSchema:'rundo_core_v18_migrations'};
  await migrate(db,options);
  const owner=randomUUID();
  await db.insert(schema.users).values({id:owner,dailyBudgetUsd:'12.50'});
  await migrate(db,options);
  assert.equal((await db.select().from(schema.users))[0]?.id,owner);
  assert.deepEqual((await pg.query('SELECT label FROM public.approvals')).rows,[{label:'preview fixture'}]);
  assert.deepEqual((await pg.query<{tablename:string}>("SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='rundo_core_v18' ORDER BY tablename")).rows.map(x=>x.tablename),
    ['agent_providers','approvals','nodes','session_events','sessions','users']);
});

test('core tables fence parents and nodes by owner and reject invalid root and budget values',async t=>{
  const pg=new PGlite();
  t.after(()=>pg.close());
  const db=drizzle(pg,{schema});
  await migrate(db,{migrationsFolder:folder,migrationsSchema:'rundo_core_v18_migrations'});
  const a=randomUUID(),b=randomUUID(),node=randomUUID(),root=randomUUID(),child=randomUUID();
  await db.insert(schema.users).values([{id:a},{id:b}]);
  await assert.rejects(db.insert(schema.users).values({id:randomUUID(),dailyBudgetUsd:'-1'}).execute(),code('23514'));
  await assert.rejects(db.insert(schema.users).values({id:randomUUID(),dailyBudgetUsd:'NaN'}).execute(),code('23514'));
  await db.insert(schema.nodes).values({id:node,userId:a,machineId:'fixture',name:'Mock',os:'linux',capabilities:{}});
  const prefs={agentName:'mock',mode:'interactive' as const,rootThreadId:'mock-thread'};
  await db.insert(schema.sessions).values({...prefs,id:root,userId:a,nodeId:node});
  await assert.rejects(db.insert(schema.sessions).values({...prefs,id:randomUUID(),userId:b,nodeId:node}).execute(),code('23503'));
  await assert.rejects(db.insert(schema.sessions).values({...prefs,id:randomUUID(),userId:b,parentSessionId:root,depth:1}).execute(),code('23503'));
  await assert.rejects(db.insert(schema.sessions).values({...prefs,id:randomUUID(),userId:a,depth:1}).execute(),code('23514'));
  await db.insert(schema.sessions).values({...prefs,id:child,userId:a,parentSessionId:root,depth:1});
  await db.insert(schema.sessionEvents).values({id:randomUUID(),sessionId:child,traceId:'fixture',eventType:'semantic_step',payload:{label:'Mock step'}});
  const [approval]=await db.insert(schema.approvals).values({id:randomUUID(),sessionId:child,category:'start',riskLevel:'low',action:{intent:'mock-start'}}).returning();
  assert.equal(approval?.status,'pending');
});
