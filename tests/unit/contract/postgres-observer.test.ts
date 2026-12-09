import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {postgresObserverApp} from '../../helpers/server/postgres-observer.ts';
import type {Queryable} from '../../../packages/db/src/postgres/queryable.ts';

test('PostgreSQL observer runs only scoped metadata SELECTs and rejects all writes',async()=>{
  const identifier=randomUUID(),token='a'.repeat(64),other=randomUUID();
  const queries:{sql:string;params:unknown[]}[]=[];
  let badTimeline=false;
  const db:Queryable={async query<T>(sql:string,params:unknown[]){
    queries.push({sql,params});
    if(params[2]!==identifier)return {rows:[]};
    return {rows:[{id:identifier,state:'running',approval:'approved',privateText:'not for observer',
      events:[{seq:badTimeline?9:3,kind:'state',state:'running',raw:'not for observer'}]} as unknown as T]};
  }};
  const observer=postgresObserverApp(db,token),path='/v1/observer/tasks/'+identifier+'?after=2';
  const auth={headers:{authorization:'Bearer '+token}};
  assert.equal((await observer.request(path)).status,401);
  assert.equal((await observer.request('/v1/tasks', {...auth,method:'POST'})).status,405);
  assert.equal((await observer.request(path,{...auth,method:'DELETE'})).status,405);
  assert.equal((await observer.request('/__test/workspace',auth)).status,404);
  assert.equal((await observer.request('/v1/observer/tasks/'+identifier+'?after=-1',auth)).status,400);
  assert.equal(queries.length,0);
  const requested=await observer.request(path,auth);
  assert.equal(requested.headers.get('cache-control'),'no-store');
  assert.deepEqual(await requested.json(),{readOnly:true,task:{id:identifier,state:'running',approval:'approved'},
    events:[{seq:3,kind:'state',state:'running'}],nextAfter:3,hasMore:false});
  assert.equal(queries.length,1);
  assert.match(queries[0].sql.trim(),/^SELECT t\.id/);
  assert.match(queries[0].sql,/t\.tenant=\$1 AND t\.actor=\$2 AND t\.id=\$3/);
  assert.deepEqual(queries[0].params,['preview','owner',identifier,2]);
  assert.equal((await observer.request('/v1/observer/tasks/'+other,auth)).status,404);
  badTimeline=true;
  assert.equal((await observer.request(path,auth)).status,503);
});
