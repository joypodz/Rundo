import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import test from 'node:test';
import {Conflict} from '../../helpers/server/data/index.ts';
import type {Queryable} from '../../../packages/db/src/postgres/queryable.ts';
import {mockAgentStatusRoutes} from '../../helpers/server/legacy-preview/mock-agent-status.ts';
import {PostgresMockCompletion,readPostgresCompletionSecret} from '../../helpers/server/postgres-mock-completion.ts';

test('PostgreSQL Mock completion is explicitly gated with its own independent secret',()=>{
  const token='a'.repeat(64),channel='b'.repeat(64),fixture='c'.repeat(64);
  assert.equal(readPostgresCompletionSecret(true,token,channel,{}),undefined);
  for(const value of [token,channel,'not-a-secret']){
    assert.throws(()=>readPostgresCompletionSecret(true,token,channel,{RUNDO_MOCK_PG_COMPLETION_SECRET:value}),/独立/);
  }
  assert.throws(()=>readPostgresCompletionSecret(false,token,channel,{RUNDO_MOCK_PG_COMPLETION_SECRET:fixture}),/开启模拟转向/);
  assert.equal(readPostgresCompletionSecret(true,token,channel,{RUNDO_MOCK_PG_COMPLETION_SECRET:fixture}),fixture);
});

test('PostgreSQL completion-only route authenticates intent and binds the asynchronous call to original scope',async()=>{
  const secret='c'.repeat(64),who={tenant:'fixture-tenant',actor:'fixture-owner'};
  const id=randomUUID(),executionId=randomUUID(),at=1_800_000_000_000;
  const values:unknown[][]=[];
  let outcome:string|null='held';
  const query=async<T>(sql:string,params:unknown[])=>{
    assert.equal(sql,'SELECT rundo_mock_request_completion($1,$2,$3,$4,$5,$6) AS outcome');
    values.push(params);
    return {rows:[{outcome} as T]};
  };
  const ledger=new PostgresMockCompletion({query} as Queryable,()=>at);
  const app=mockAgentStatusRoutes(()=>who,ledger,secret,()=>at,{completionOnly:true});
  const send=(path='request-completion',prefix='rundo/mock-completion/v1')=>{
    const body=JSON.stringify({externalId:executionId,seq:1,operation:'request-completion'});
    const digest=createHmac('sha256',Buffer.from(secret,'hex')).update(prefix+'\n'+id+'\n'+at+'\n'+body).digest('hex');
    return app.request('/v1/mock/tasks/'+id+'/'+path,{method:'POST',body,headers:{
      'x-rundo-agent-time':String(at),'x-rundo-agent-signature':'v1='+digest,'content-type':'application/json'}});
  };
  assert.equal((await send('agent-callback')).status,404);
  assert.equal((await send('request-completion','rundo/mock-agent/v1')).status,401);
  assert.deepEqual(values,[]);
  const held=await send();
  assert.equal(held.status,202);
  assert.deepEqual(await held.json(),{state:'running',completion:'held',reason:'operator-steering'});
  assert.deepEqual(values,[[who.tenant,who.actor,id,executionId,1,at]]);
  outcome='completed';
  assert.deepEqual(await (await send()).json(),{seq:1,state:'succeeded',duplicate:false});
  outcome='duplicate';
  assert.deepEqual(await (await send()).json(),{seq:1,state:'succeeded',duplicate:true});
  outcome='conflict';
  await assert.rejects(ledger.acceptMockAgentStatus(who,id,{externalId:executionId,seq:1,state:'succeeded'},true),Conflict);
  assert.equal((await send()).status,409);
  outcome=null;
  assert.equal((await send()).status,404);
});
