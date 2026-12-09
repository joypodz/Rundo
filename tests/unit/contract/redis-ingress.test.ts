import assert from 'node:assert/strict';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import test from 'node:test';
import {createRedisIngress,ingressLeaseMs,RedisIngressUnavailable,redisIngressLease} from '../../../apps/server/src/bus/redis-ingress.ts';
import {makeProtocolFixture} from '../../helpers/server/legacy-preview/protocol-fixture.ts';
import {makeApp} from '../../helpers/server/legacy-preview/app.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';
import {Ledger} from '../../helpers/server/data/index.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';

const scope={tenant:'private-org',channel:'slack' as const,installation:'fixture'};
const event={channel:'slack' as const,installation:'fixture',thread:'private-thread',messageId:'private-message',text:'private text'};

test('Redis serializes a scoped attempt without replacing SQL receipts, and does not expose source values',async()=>{
  const leases=new Map<string,string>(),commands:string[][]=[];
  const gate=redisIngressLease(async args=>{
    commands.push(args);
    if(args[0]==='SET'){
      assert.equal(args[3],'NX');assert.equal(args[4],'PX');assert.equal(args[5],String(ingressLeaseMs));
      if(leases.has(args[1]!))return null;
      leases.set(args[1]!,args[2]!);return 'OK';
    }
    assert.equal(args[0],'EVAL');assert.match(args[1]!,/GET.*DEL/);
    if(leases.get(args[3]!)!==args[4])return 0;
    leases.delete(args[3]!);return 1;
  },'staging');
  const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();
  const first=gate(scope,event,async()=>{entered.resolve();await finish.promise;return {id:'sql-receipt',duplicate:false};});
  try{
    await entered.promise;
    await assert.rejects(gate(scope,{...event,text:'a conflicting body'},()=>assert.fail('contending request must not enter SQL')),RedisIngressUnavailable);
    assert.equal(await gate({...scope,tenant:'another'},event,()=>42),42);
  }finally{finish.resolve();}
  assert.deepEqual(await first,{id:'sql-receipt',duplicate:false});
  assert.deepEqual(await gate(scope,event,()=>({id:'sql-receipt',duplicate:true})),{id:'sql-receipt',duplicate:true});
  assert.doesNotMatch(JSON.stringify(commands),/private-org|private-thread|private-message|private text/);
  assert.match(commands[0]?.[1]??'',/^rundo:ingress:v1:staging:[a-f0-9]{64}$/);
  assert.equal(leases.size,0);
});

test('lost Redis replies fail closed; releasing a stale attempt cannot delete a newer token',async()=>{
  const error=new Error('password sentinel');
  await assert.rejects(redisIngressLease(async()=>{throw error;},'staging')(scope,event,()=>assert.fail('must not admit')),
    e=>e instanceof RedisIngressUnavailable&&!e.message.includes('sentinel'));
  let token='',released='';
  const entered=Promise.withResolvers<void>(),finish=Promise.withResolvers<void>();
  const gate=redisIngressLease(async args=>{
    if(args[0]==='SET'){token=args[2]!;return 'OK';}
    released=args[4]!;assert.notEqual(released,token);return 0;
  },'staging');
  const inflight=gate(scope,event,async()=>{entered.resolve();await finish.promise;throw error;});
  await entered.promise;
  const original=token;token='new-lease';
  finish.resolve();
  await assert.rejects(inflight,e=>e===error);
  assert.equal(released,original);
  assert.equal(token,'new-lease');
});

test('Redis is opt-in and denies cleartext to a remote host or ambiguous namespace',()=>{
  assert.equal(createRedisIngress({}),undefined);
  assert.throws(()=>createRedisIngress({RUNDO_REDIS_INGRESS_URL:'redis://host.invalid/0',RUNDO_REDIS_INGRESS_NAMESPACE:'rundo'}),/TLS/);
  assert.throws(()=>createRedisIngress({RUNDO_REDIS_INGRESS_URL:'rediss://host.invalid/0'}),/命名空间/);
  assert.throws(()=>createRedisIngress({RUNDO_REDIS_INGRESS_URL:'redis://127.0.0.1/0',RUNDO_REDIS_INGRESS_NAMESPACE:'staging:x'}),/命名空间/);
  createRedisIngress({RUNDO_REDIS_INGRESS_URL:'redis://127.0.0.1/0',RUNDO_REDIS_INGRESS_NAMESPACE:'staging'})?.close();
});

test('signed gateway retries Redis unavailability without inventing a durable receipt',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const who={tenant:'fixture',actor:'owner'}, plane=new ControlPlane(db,new MockDriver(),'preview-mock');
  let reachable=false,calls=0;
  const gate=redisIngressLease(async args=>{
    calls++;
    if(!reachable)throw Error('offline');
    return args[0]==='SET'?'OK':1;
  },'stage');
  const key=randomBytes(32).toString('hex');
  const signing=createHmac('sha256',Buffer.from(key,'hex')).update('rundo/fixture/slack/v1').digest('hex');
  const fixture=makeProtocolFixture((scope,owner,event)=>gate(scope,event,()=>plane.receiveExternal(scope,owner,event,()=>true)),key);
  const app=makeApp(plane,()=>who,undefined,undefined,undefined,false,fixture);
  const stamp=String(Math.floor(Date.now()/1000));
  const body=JSON.stringify({type:'event_callback',team_id:'TFIXTURE',api_app_id:'AFIXTURE',event_id:randomUUID().replaceAll('-',''),
    event:{type:'app_mention',user:'UFIXTURE',channel:'CFIXTURE',ts:stamp+'.000002',thread_ts:stamp+'.000001',text:'<@UBOTFIXTURE> fixture'}});
  const sign='v0='+createHmac('sha256',signing).update('v0:'+stamp+':').update(body).digest('hex');
  const post=(signature=sign)=>app.request('/v1/mock/channels/slack',{method:'POST',body,headers:{
    'content-type':'application/json','x-slack-request-timestamp':stamp,'x-slack-signature':signature,
  }});
  assert.equal((await post('bad')).status,401);assert.equal(calls,0);
  const offline=await post();assert.equal(offline.status,503);assert.equal(offline.headers.get('retry-after'),'1');
  assert.deepEqual(db.receipts(who,'accepted'),[]);
  reachable=true;
  const first=await post();assert.equal(first.status,201);
  const {id}=await first.json() as {id:string};
  const retry=await post();assert.equal(retry.status,200);
  assert.deepEqual(await retry.json(),{id,duplicate:true});
  assert.equal(db.receipts(who,'accepted').length,1);
});
