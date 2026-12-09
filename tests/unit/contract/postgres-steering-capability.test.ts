import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import test from 'node:test';
import {PostgresMockDriver} from '../../helpers/server/postgres-mock-driver.ts';
import {readPostgresSteeringFlag} from '../../helpers/server/postgres-preview-config.ts';
import type {Queryable} from '../../../packages/db/src/postgres/queryable.ts';

test('PostgreSQL steering requires explicit opt-in and sends no raw instructions to its acknowledgement store',async()=>{
  assert.equal(readPostgresSteeringFlag('sqlite',{}),false);
  assert.equal(readPostgresSteeringFlag('postgres',{}),false);
  assert.equal(readPostgresSteeringFlag('postgres',{RUNDO_MOCK_PG_STEERING:'1'}),true);
  assert.throws(()=>readPostgresSteeringFlag('sqlite',{RUNDO_MOCK_PG_STEERING:'1'}),/仅用于/);
  assert.throws(()=>readPostgresSteeringFlag('postgres',{RUNDO_MOCK_PG_STEERING:'yes'}),/0 或 1/);
  const calls:{sql:string;params:unknown[]}[]=[];
  const command=randomUUID(),execution='synthetic-original',text='synthetic private task instruction';
  const db:Queryable={async query<T>(sql:string,params:unknown[]){
    calls.push({sql,params});
    return {rows:[{id:command} as unknown as T]};
  }};
  const ordinary=new PostgresMockDriver(db);
  assert.equal(ordinary.capabilities.mockSteering,undefined);
  await assert.rejects(ordinary.steerMock(execution,command,text),/未开启/);
  assert.equal(calls.length,0);
  const enabled=new PostgresMockDriver(db,()=>1000,true);
  await enabled.steerMock(execution,command,text);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].params,[command,execution,createHash('sha256').update(text).digest('hex'),1000]);
  assert.doesNotMatch(JSON.stringify(calls),/synthetic private task instruction/);
  assert.match(calls[0].sql,/q.state='sending'/);
});
