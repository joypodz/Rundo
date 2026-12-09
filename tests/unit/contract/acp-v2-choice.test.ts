import {makeAcpFixtureApp} from '../../helpers/acp-fixture-app.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PassThrough} from 'node:stream';
import {setImmediate as tick} from 'node:timers/promises';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';
import {Ledger} from '../../helpers/server/data/index.ts';
import {WebChannelSource} from '../../helpers/protocol/preview.ts';
import test from 'node:test';
import {AcpMockDriver} from '../../helpers/agent-drivers/acp-mock-driver.ts';
import {JsonLineRpc} from '../../../packages/agent-drivers/src/transport/json-line-rpc.ts';
import type {AcpModelChoice} from '../../../packages/agent-drivers/src/acp/v2-choice.ts';

const catalog=(model='small',effort='quick')=>[
  {configId:'model',name:'模型',category:'model',type:'select',currentValue:model,
    options:[{groupId:'fixture',name:'测试',options:[{value:'small',name:'小'},{value:'large',name:'大'}]}]},
  {configId:'effort',name:'推理',category:'thought_level',type:'select',currentValue:effort,
    options:[{value:'quick',name:'快'},{value:'deep',name:'深'}]},
];
const model={category:'model',configId:'model',value:'large'} as const;
const effort={category:'thought_level',configId:'effort',value:'deep'} as const;

function synthetic(enabled:boolean){
  const requests:Array<{sessionId:string;params:Record<string,unknown>;respond(value:unknown):void}>=[];
  const drivers:string[]=[];
  const connections:Array<{notify(opts:unknown):void;disconnect():void}>=[];
  const driver=new AcpMockDriver('/fixture/selection',(observe)=>{
    const stdin=new PassThrough(),stdout=new PassThrough(),sessionId=randomUUID();
    let alive=true;
    const rpc=new JsonLineRpc(stdout,stdin,'jsonrpc',observe);
    const send=(frame:object)=>stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
    stdin.on('data',chunk=>{
      const {id,method,params}=JSON.parse(String(chunk)) as {id:number;method:string;params:Record<string,unknown>};
      drivers.push(method);
      const respond=(result:unknown)=>send({id,result});
      if(method==='initialize')respond({protocolVersion:2,capabilities:{session:{}},info:{name:'shape-fixture',version:'2'}});
      else if(method==='session/new')respond({sessionId,configOptions:catalog()});
      else if(method==='session/prompt'){
        respond({messageId:randomUUID()});
        send({method:'session/update',params:{sessionId,update:{sessionUpdate:'state_update',state:'running'}}});
      }else if(method==='session/set_config_option')requests.push({sessionId,params,respond});
      else assert.fail('unexpected wire method');
    });
    connections.push({notify:configOptions=>send({method:'session/update',params:{sessionId,
      update:{sessionUpdate:'config_option_update',configOptions}}}),disconnect(){alive=false;rpc.close();}});
    return {kind:'synthetic-acp-wire',rpc,connected:()=>alive};
  },{allowSyntheticModelChoice:enabled});
  const start=async()=>{
    const id=randomUUID();
    return (await driver.start({runId:id,idempotencyKey:id+':start',prompt:'synthetic choices'})).externalId;
  };
  return {driver,requests,drivers,connections,start};
}

test('only an opted-in synthetic connection can submit a selection',async t=>{
  const f=synthetic(false);t.after(()=>f.driver.close());
  const handle=await f.start();
  assert.equal(f.driver.getSessionModelOptions(handle)?.options.length,2);
  assert.equal(f.driver.getSyntheticModelChoiceCatalog(handle),undefined);
  await assert.rejects(f.driver.chooseSyntheticSessionModel(handle,randomUUID(),model));
  assert.equal(f.requests.length,0);
});

test('one-owner-context selections are exact, fenced and serialize before complete authoritative reply',async t=>{
  const f=synthetic(true);t.after(()=>f.driver.close());
  const one=await f.start(),other=await f.start();
  const current=()=>f.driver.getSyntheticModelChoiceCatalog(one)!;
  const before=current();
  await assert.rejects(f.driver.chooseSyntheticSessionModel(other,before.fence,model));
  for(const bad of [{...model,value:'大'},{...model,configId:'mode'},{...model,category:'thought_level'},{...model,value:'small'}] satisfies AcpModelChoice[]){
    await assert.rejects(f.driver.chooseSyntheticSessionModel(one,before.fence,bad));
  }
  assert.equal(f.requests.length,0);

  const changed=f.driver.chooseSyntheticSessionModel(one,before.fence,model);
  assert.deepEqual(f.requests[0]?.params,{sessionId:f.requests[0]?.sessionId,configId:'model',type:'id',value:'large'});
  assert.equal(f.driver.getSyntheticModelChoiceCatalog(one),undefined);
  await assert.rejects(f.driver.chooseSyntheticSessionModel(one,before.fence,effort));
  assert.equal(f.requests.length,1);
  f.requests[0].respond({configOptions:catalog('large')});
  assert.deepEqual(await changed,{status:'confirmed'});
  assert.deepEqual(current().catalog.options.map(row=>row.currentValue),['large','quick']);
  const after=current();
  assert.notEqual(after.fence,before.fence);
  await assert.rejects(f.driver.chooseSyntheticSessionModel(one,before.fence,effort));

  const asked=f.driver.chooseSyntheticSessionModel(one,after.fence,effort);
  assert.deepEqual(f.requests[1]?.params,{sessionId:f.requests[0]?.sessionId,configId:'effort',type:'id',value:'deep'});
  f.connections[0].notify(catalog('small','quick')); // A more recent full authoritative snapshot.
  f.requests[1].respond({configOptions:catalog('large','deep')});
  assert.deepEqual(await asked,{status:'superseded'});
  assert.deepEqual(current().catalog.options.map(row=>row.currentValue),['small','quick']);
  assert.deepEqual(f.driver.getSyntheticModelChoiceCatalog(other)?.catalog.options.map(row=>row.currentValue),['small','quick']);
  assert.equal(f.requests.length,2);
});

test('lost or incompatible reply is not retried and write access returns only with a fresh snapshot',async t=>{
  const f=synthetic(true);t.after(()=>f.driver.close());
  const handle=await f.start();
  const old=f.driver.getSyntheticModelChoiceCatalog(handle)!;
  const lost=f.driver.chooseSyntheticSessionModel(handle,old.fence,model);
  assert.deepEqual(await lost,{status:'unknown'});
  assert.deepEqual(f.driver.getSessionModelOptions(handle),{source:'acp-v2-session',status:'unavailable',options:[]});
  assert.equal(f.driver.getSyntheticModelChoiceCatalog(handle),undefined);
  assert.equal(f.requests.length,1);
  f.requests[0].respond({configOptions:catalog('large')}); // Late response cannot restore a stale write.
  assert.equal(f.driver.getSyntheticModelChoiceCatalog(handle),undefined);
  f.connections[0].notify(catalog());
  const fresh=f.driver.getSyntheticModelChoiceCatalog(handle)!;
  assert.notEqual(fresh.fence,old.fence);
  await assert.rejects(f.driver.chooseSyntheticSessionModel(handle,old.fence,model));
  const incomplete=f.driver.chooseSyntheticSessionModel(handle,fresh.fence,model);
  f.requests[1].respond({configOptions:catalog('small')});
  assert.deepEqual(await incomplete,{status:'unknown'});
  assert.equal(f.driver.getSyntheticModelChoiceCatalog(handle),undefined);
  assert.equal(f.requests.length,2);
  f.connections[0].disconnect();
  await assert.rejects(f.driver.chooseSyntheticSessionModel(handle,fresh.fence,model));
  assert.equal(f.drivers.includes('session/resume'),false);
});

test('Web choice accepts only an opaque current choice from the original scoped task',async t=>{
  const f=synthetic(true),db=new Ledger(':memory:');t.after(()=>{f.driver.close();db.close();});
  const who={tenant:'fixture',actor:'owner'};
  const api=new ControlPlane(db,f.driver,'synthetic-acp-choice-proof');
  const app=makeAcpFixtureApp(api,req=>{
    const actor=req.headers.get('authorization');return actor?{...who,actor}:undefined;
  },f.driver);
  const create=async()=>{
    const task=api.receive(who,{...WebChannelSource,messageId:randomUUID(),text:'synthetic'}).task;
    assert.equal((await api.tick(who,task.id))?.state,'running');
    return task.id;
  };
  const first=await create(),second=await create();
  const path=(id:string)=>'/v1/tasks/'+id+'/mock-session-models';
  const post=(id:string,body:object,actor='owner')=>app.request(path(id)+'/choice',{
    method:'POST',headers:{authorization:actor,'content-type':'application/json'},body:JSON.stringify(body),
  });
  const view=await (await app.request(path(first),{headers:{authorization:'owner'}})).json() as {
    readOnly:boolean;groups:Array<{choices:Array<{name:string;current:boolean;choiceKey?:string}>}>};
  assert.equal(view.readOnly,false);
  const choiceKey=view.groups[0].choices.find(row=>!row.current)?.choiceKey;
  assert.match(choiceKey??'',/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(view),/configId|currentValue|sessionId|"value"/);
  assert.equal((await post(first,{choiceKey},'other')).status,404);
  assert.equal((await post(second,{choiceKey})).status,409);
  assert.equal((await post(first,{choiceKey,configId:'model'})).status,400);
  assert.equal(f.requests.length,0);
  const pending=post(first,{choiceKey});
  for(let i=0;i<10&&f.requests.length===0;i++)await tick();
  assert.equal(f.requests.length,1);
  f.requests[0].respond({configOptions:catalog('large')});
  assert.deepEqual(await (await pending).json(),{mockOnly:true,status:'confirmed'});
  assert.equal((await post(first,{choiceKey})).status,409);
  const refreshed=await (await app.request(path(first),{headers:{authorization:'owner'}})).json() as typeof view;
  assert.equal(refreshed.groups[0].choices.find(row=>row.current)?.name,'大');
  assert.equal(refreshed.groups[1].choices.find(row=>row.current)?.name,'快');
  assert.equal(f.requests.length,1);
});
