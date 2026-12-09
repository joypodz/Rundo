import {sql} from 'drizzle-orm';
import {bigint,check as pgCheck,pgTable,primaryKey as pgKey,text as pgText} from 'drizzle-orm/pg-core';
import {check as sqliteCheck,integer,primaryKey as sqliteKey,sqliteTable,text as sqliteText} from 'drizzle-orm/sqlite-core';

// The equivalent startup DDL stays separate so the runtime does not import Drizzle tooling.
export const sqliteRuntimeMemories=sqliteTable('runtime_memories',{
  tenant:sqliteText().notNull(),actor:sqliteText().notNull(),workspace:sqliteText().notNull(),
  id:sqliteText().notNull(),body:sqliteText().notNull(),createdAt:integer('created_at').notNull(),
},t=>[
  sqliteKey({columns:[t.tenant,t.actor,t.workspace,t.id]}),
  sqliteCheck('sqlite_memory_bounds',sql`length(${t.tenant}) BETWEEN 1 AND 128 AND length(${t.actor}) BETWEEN 1 AND 128
    AND length(${t.workspace}) BETWEEN 1 AND 128 AND length(${t.id})=36
    AND length(trim(${t.body})) BETWEEN 1 AND 2000 AND ${t.createdAt}>=0`),
]);
export const postgresRuntimeMemories=pgTable('rundo_runtime_memories',{
  tenant:pgText().notNull(),actor:pgText().notNull(),workspace:pgText().notNull(),
  id:pgText().notNull(),body:pgText().notNull(),createdAt:bigint('created_at',{mode:'bigint'}).notNull(),
},t=>[
  pgKey({columns:[t.tenant,t.actor,t.workspace,t.id]}),
  pgCheck('pg_memory_bounds',sql`length(${t.tenant}) BETWEEN 1 AND 128 AND length(${t.actor}) BETWEEN 1 AND 128
    AND length(${t.workspace}) BETWEEN 1 AND 128 AND length(${t.id})=36
    AND length(trim(${t.body})) BETWEEN 1 AND 2000 AND ${t.createdAt}>=0`),
]);
