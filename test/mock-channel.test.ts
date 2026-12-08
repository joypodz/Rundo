import assert from 'node:assert/strict';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {makeMockIngress} from '../tests/helpers/server/legacy-preview/mock-channel.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {Ledger} from '../packages/db/src/index.ts';

const who={tenant:'private-team',actor:'owner'};
const at=Date.UTC(2026,0,1);
const url='/v1/mock/channel';
const key=randomBytes(32).toString('hex');
const signature=(body:string,timestamp:string)=>'v1='+createHmac('sha256',Buffer.from(key,'hex'))
  .update('rundo/mock-channel/v1\n'+timestamp+'\n').update(body).digest('hex');
const request=(data:object,opts:{signed?:string;at?:number;auth?:string}={})=>{
  const body=JSON.stringify(data),timestamp=String(opts.at??at);
  return {method:'POST',body,headers:{
    'content-type':'application/json',authorization:opts.auth??'owner',
    'x-rundo-timestamp':timestamp,'x-rundo-signature':opts.signed??signature(body,timestamp),
  }};
};
const message={sender:'mock-sender',thread:'channel-thread',id:randomUUID(),text:'a mock request'};
const auth=(r:Request)=>r.headers.get('authorization')==='owner'?who:undefined;

test('signed Mock ingress rejects untrusted inputs before admitting a task',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const plane=new ControlPlane(db,new MockDriver(),'mock');
  const off=makeApp(plane,auth);
  assert.equal((await off.request(url,request(message))).status,404);
  const app=makeApp(plane,auth,undefined,makeMockIngress(plane,key,()=>at));
  assert.equal((await app.request(url,request(message,{auth:'stranger'}))).status,401);
  assert.equal((await app.request(url,request(message,{at:at-300_001}))).status,401);
  assert.equal((await app.request(url,request(message,{at:at+300_001}))).status,401);
  const signed=signature(JSON.stringify(message),String(at));
  assert.equal((await app.request(url,request({...message,text:'changed'},{signed}))).status,401);
  assert.equal((await app.request(url,request({...message,sender:'unknown-sender'}))).status,400);
  assert.equal((await app.request(url,request({...message,tenant:'another-user'}))).status,400);
  assert.equal((await app.request(url,request({...message,text:'x'.repeat(17_000)}))).status,413);
  assert.equal(db.receipts(who,'accepted').length,0);
});

test('signed retry after restart reuses original task and queues only its original-thread result',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-mock-channel-')),path=join(dir,'ledger.sqlite');
  let db=new Ledger(path);
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver();
  let plane=new ControlPlane(db,driver,'mock'),app=makeApp(plane,auth,undefined,makeMockIngress(plane,key,()=>at));
  const accepted=await app.request(url,request(message));assert.equal(accepted.status,201);
  const {id}=await accepted.json() as {id:string};
  db.close();db=new Ledger(path);
  plane=new ControlPlane(db,driver,'mock');app=makeApp(plane,auth,undefined,makeMockIngress(plane,key,()=>at));
  const repeated=await app.request(url,request(message));
  assert.equal(repeated.status,200);
  assert.deepEqual(await repeated.json(),{id,duplicate:true});
  assert.equal((await app.request(url,request({...message,text:'other task'}))).status,409);
  const running=await plane.tick(who,id);driver.finish(running!.externalId!);
  await plane.tick(who,id);
  const result=db.claimDelivery({tenant:who.tenant,channel:'slack',installation:'rundo-mock'},Date.now(),1_000,2)!;
  assert.equal(result.thread,message.thread);
  assert.equal(result.taskId,id);
  assert.equal(db.receipts(who,'accepted').length,1);
  assert.equal(db.receipts(who).length,1);
});


test('Mock client pulls status from its original thread and acknowledges once across restarts',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-local-ack-')),path=join(dir,'ledger.sqlite');
  let db=new Ledger(path);
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver();
  let plane=new ControlPlane(db,driver,'mock');
  const selector=(r:Request)=>r.headers.get('authorization')==='owner'?who:
    r.headers.get('authorization')==='stranger'?{...who,actor:'stranger'}:undefined;
  let app=makeApp(plane,selector,undefined,makeMockIngress(plane,key,()=>at));
  const {id}=await (await app.request(url,request(message))).json() as {id:string};
  const running=await plane.tick(who,id);
  driver.finish(running!.externalId!);
  await plane.tick(who,id);
  const receiptId=id+':terminal';
  const list=(thread:string,authorization='owner')=>app.request(url+'/receipts?thread='+thread,{headers:{authorization}});
  const ack=(thread:string,authorization='owner')=>app.request(url+'/receipts/ack',{method:'POST',
    body:JSON.stringify({id:receiptId,thread}),headers:{authorization,'content-type':'application/json'}});
  const expected={messages:[{id:receiptId,taskId:id,state:'succeeded'}]};
  assert.deepEqual(await (await list(message.thread)).json(),expected);
  assert.deepEqual(await (await list(message.thread)).json(),expected);
  assert.deepEqual(await (await list(message.thread,'stranger')).json(),{messages:[]});
  assert.deepEqual(await (await list('other-thread')).json(),{messages:[]});
  assert.equal((await ack(message.thread,'stranger')).status,404);
  assert.equal((await ack('other-thread')).status,404);
  assert.deepEqual(await (await ack(message.thread)).json(),{id:receiptId,duplicate:false});
  db.close();db=new Ledger(path);plane=new ControlPlane(db,driver,'mock');
  app=makeApp(plane,selector,undefined,makeMockIngress(plane,key,()=>at));
  assert.deepEqual(await (await ack(message.thread)).json(),{id:receiptId,duplicate:true});
  assert.deepEqual(await (await list(message.thread)).json(),{messages:[]});
  assert.equal(db.deliveryStatus(who,id)?.receipt,'mock-local:'+receiptId);
});
