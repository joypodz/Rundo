import {makeAcpFixtureApp} from '../../helpers/acp-fixture-app.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PassThrough} from 'node:stream';
import test from 'node:test';
import {AcpMockDriver} from '../../helpers/agent-drivers/acp-mock-driver.ts';
import {JsonLineRpc} from '../../../packages/agent-drivers/src/transport/json-line-rpc.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../../helpers/server/legacy-preview/app.ts';
import {Ledger,type Task} from '../../helpers/server/data/index.ts';
import {WebChannelSource} from '../../helpers/protocol/preview.ts';
import {listenFixtureWeb} from '../../helpers/contract/loopback-web.ts';

const owner={tenant:'fixture',actor:'owner'},driverId='acp-mock-proof';
const providerPrivate='fixture-agent-private-data';
const modelOption=(currentValue:string)=>({configId:'fixture_model',category:'model',name:'模型',type:'select',currentValue,
  options:[{value:'initial',name:'Initial'}, {value:'changed',name:'Changed'}],private:providerPrivate});
function fixture(options:{needsAuth?:boolean;losePrompt?:boolean;modelSetup?:boolean}={}){
  const calls:string[]=[];
  const sessionId='fixture_'+randomUUID(),messageId='private_'+randomUUID();
  type Connection={close():void;state(value:string,stopReason?:string,id?:string):void;catalog(value:unknown,id?:string):void};
  const connections:Connection[]=[];
  let denyResume=false;
  const driver=new AcpMockDriver('/fixture/acp',observe=>{
    const clientInput=new PassThrough(),clientOutput=new PassThrough();
    let connected=true;
    const rpc=new JsonLineRpc(clientInput,clientOutput,'jsonrpc',observe);
    const send=(value:Record<string,unknown>)=>clientInput.write(JSON.stringify({jsonrpc:'2.0',...value})+'\n');
    const state=(value:string,stopReason?:string,id=sessionId)=>{
      send({method:'session/update',params:{sessionId:id,
        update:{sessionUpdate:'state_update',state:value,stopReason,data:providerPrivate}}});
    };
    const catalogFrame=(value:unknown,id=sessionId)=>({method:'session/update',params:{sessionId:id,
      update:{sessionUpdate:'config_option_update',configOptions:value}}});
    const connection={close(){connected=false;rpc.close();},state,
      catalog(value:unknown,id?:string){const frame=catalogFrame(value,id);observe(frame.method,frame.params);}};
    const sendSetup=(id:number|undefined)=>{
      // The first frame may share a chunk with a state change that happened after setup.
      const frames=[{id,result:{sessionId,configOptions:[modelOption('initial')]}},catalogFrame([modelOption('changed')])];
      clientInput.write(frames.map(frame=>JSON.stringify({jsonrpc:'2.0',...frame})).join('\n')+'\n');
    };
    connections.push(connection);
    clientOutput.on('data',chunk=>{
      const {id,method,params}=JSON.parse(String(chunk)) as {id?:number;method:string;params:Record<string,unknown>};
      calls.push(method);
      const reply=(result:unknown)=>send({id,result});
      switch(method){
        case 'initialize':
          reply({protocolVersion:2,capabilities:{session:{}},info:{name:'fixture',version:'2'},
            authMethods:options.needsAuth?[{id:providerPrivate}]:[]});
          break;
        case 'session/new':
          assert.deepEqual(params,{cwd:'/fixture/acp',mcpServers:[]});
          if(options.modelSetup)sendSetup(id);else reply({sessionId});
          break;
        case 'session/prompt':
          assert.equal(params.sessionId,sessionId);
          assert.match(String(params.idempotencyKey),/:start$/);
          if(options.losePrompt){connection.close();break;}
          reply({messageId});
          state('running');
          break;
        case 'session/resume':
          assert.deepEqual(params,{sessionId,cwd:'/fixture/acp',mcpServers:[]});
          // A foreign-session message cannot satisfy the resume proof.
          state('running',undefined,denyResume?'unrelated-session':sessionId);
          if(options.modelSetup)sendSetup(id);else reply({sessionId});
          break;
        case 'session/cancel':
          assert.equal(id,undefined);
          assert.deepEqual(params,{sessionId});
          break;
        default:assert.fail('Unexpected synthetic ACP command');
      }
    });
    return {kind:'synthetic-acp-wire',rpc,connected:()=>connected};
  });
  return {driver,calls,sessionId,messageId,disconnect(){connections.at(-1)!.close();},
    note(value:string,reason?:string,id?:string){connections.at(-1)?.state(value,reason,id);},
    setDenyResume(value:boolean){denyResume=value;},
    optionChange(wire:number,value:unknown,id?:string){connections[wire]?.catalog(value,id);}};
}

test('ACP synthetic Web driver resumes only its original session and never infers a task result from session idle',async t=>{
  const probe=fixture();let now=1000;
  const ledger=new Ledger(':memory:',()=>now);
  t.after(()=>{probe.driver.close();ledger.close();});
  const plane=new ControlPlane(ledger,probe.driver,driverId,()=>60_000);
  const {request,close}=await listenFixtureWeb(makeApp(plane,r=>r.headers.get('authorization')==='Fixture'?owner:undefined));
  t.after(close);
  assert.match(await (await request('/__test/workspace')).text(),/Web Channel/);
  const intake=await request('/v1/tasks',{...WebChannelSource,messageId:randomUUID(),text:'ACP fixture task'});
  assert.equal(intake.status,201);
  const {task}=await intake.json() as {task:Task};
  const path='/v1/tasks/'+task.id;
  assert.equal((await request(path,undefined,'Invalid')).status,401);
  assert.equal((await plane.tick(owner,task.id))?.state,'queued');
  assert.equal(probe.calls.length,0);
  const approval=task.approval!;
  assert.equal((await request(path+'/approval',{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'})).status,200);
  const result=await plane.tick(owner,task.id);
  assert.equal(result?.state,'running');
  const handle=result!.externalId!;
  assert.notEqual(handle,probe.sessionId);
  probe.setDenyResume(true);probe.disconnect();
  await assert.rejects(probe.driver.getStatus(handle),/未得到可归属的确认/);
  probe.setDenyResume(false);
  assert.deepEqual(await probe.driver.getStatus(handle),{state:'running'});
  assert.equal((await (await request(path+'/cancel',{})).json() as {task:Task}).task.state,'cancel_requested');
  assert.equal(probe.calls.filter(method=>method==='session/cancel').length,1);
  assert.equal((await plane.tick(owner,task.id))?.state,'cancel_requested');
  probe.note('idle','cancelled');
  now+=2000;
  assert.equal((await plane.tick(owner,task.id))?.state,'cancel_requested');
  const trace=await (await request(path+'/trace')).text();
  assert.doesNotMatch(trace,new RegExp([providerPrivate,probe.sessionId,probe.messageId,'"state":"cancelled"'].join('|')));
  for(const [method,count] of [['session/new',1],['session/prompt',1],['session/resume',2],['session/cancel',1]] as const)
    assert.equal(probe.calls.filter(value=>value===method).length,count);
});

test('ACP fixture stops before session creation when auth is advertised and never retries uncertain prompt insertion',async t=>{
  for(const [options,expected] of [
    [{needsAuth:true},['initialize']],
    [{losePrompt:true},['initialize','session/new','session/prompt']],
  ] as const){
    const probe=fixture(options);t.after(()=>probe.driver.close());
    const id=randomUUID(),input={runId:id,idempotencyKey:id+':start',prompt:'fixture only'};
    await assert.rejects(probe.driver.start(input),/未得到可归属的确认/);
    assert.deepEqual(probe.calls,expected);
    assert.equal(await probe.driver.lookup(input.idempotencyKey),undefined);
    await assert.rejects(probe.driver.start(input),/未得到可归属的确认/);
    assert.deepEqual(probe.calls,expected);
  }
});

test('ACP connection fences model metadata by wire epoch and commits setup before same-chunk updates', async t=>{
  const probe=fixture({modelSetup:true});
  t.after(()=>probe.driver.close());
  const runId=randomUUID(),handle=(await probe.driver.start({runId,idempotencyKey:runId+':start',prompt:'synthetic'})).externalId;
  const catalog=()=>probe.driver.getSessionModelOptions(handle);
  assert.equal(catalog()?.options[0].currentValue,'changed');
  assert.doesNotMatch(JSON.stringify(catalog()),/private-data|fixture_session/);
  assert.equal(probe.driver.getSessionModelOptions(randomUUID()),undefined);
  probe.optionChange(0,[modelOption('initial')],'other-session');
  assert.equal(catalog()?.options[0].currentValue,'changed');
  probe.disconnect();
  assert.equal(catalog(),undefined);
  assert.deepEqual(await probe.driver.getStatus(handle),{state:'running'});
  assert.equal(catalog()?.options[0].currentValue,'changed');
  probe.optionChange(0,[modelOption('initial')]); // A late notification on the closed transport.
  assert.equal(catalog()?.options[0].currentValue,'changed');
  probe.optionChange(1,[modelOption('unknown')]);
  assert.deepEqual(catalog(),{source:'acp-v2-session',status:'unavailable',options:[]});
  probe.optionChange(1,[]);
  assert.deepEqual(catalog(),{source:'acp-v2-session',status:'empty',options:[]});
  assert.deepEqual(probe.calls,['initialize','session/new','session/prompt','initialize','session/resume']);
});

test('Web reads only an owned active synthetic ACP task catalog without contacting the Agent',async t=>{
  const probe=fixture({modelSetup:true}),ledger=new Ledger(':memory:');
  t.after(()=>{probe.driver.close();ledger.close();});
  const plane=new ControlPlane(ledger,probe.driver,driverId);
  const other={...owner,actor:'other'};
  const {request,close}=await listenFixtureWeb(makeAcpFixtureApp(plane,r=>{
    const auth=r.headers.get('authorization');
    return auth==='Fixture'?owner:auth==='Other'?other:undefined;
  },probe.driver));
  t.after(close);
  const input={...WebChannelSource,messageId:randomUUID(),text:'private fixture prompt'};
  const {task}=await (await request('/v1/tasks',input)).json() as {task:Task};
  const taskPath='/v1/tasks/'+task.id,models=taskPath+'/mock-session-models';
  const withoutFixture=makeApp(plane,()=>owner);
  assert.equal((await withoutFixture.request(models)).status,404);
  assert.equal('mockSessionModels' in await (await withoutFixture.request(taskPath)).json(),false);
  const get=async()=>await (await request(models)).json() as {groups:Array<{choices:unknown[]}>};
  assert.equal((await (await request(taskPath)).json() as {mockSessionModels:boolean}).mockSessionModels,true);
  assert.equal((await request(models+'/choice',{choiceKey:'a'.repeat(64)})).status,404);
  assert.deepEqual((await get()).groups,[]);
  assert.deepEqual(probe.calls,[]);
  assert.equal((await request(models,undefined,'Other')).status,404);
  assert.equal((await request(models,undefined,'Invalid')).status,401);
  assert.equal((await request('/v1/tasks/'+randomUUID()+'/mock-session-models')).status,404);
  const cliTask=(await (await request('/v1/tasks',{...input,channel:'cli',messageId:randomUUID()})).json() as {task:Task}).task;
  assert.equal((await request('/v1/tasks/'+cliTask.id+'/mock-session-models')).status,404);
  assert.equal((await plane.tick(owner,task.id))?.state,'running');
  const calls=[...probe.calls];
  const response=await request(models);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const text=await response.text();
  assert.doesNotMatch(text, new RegExp([probe.sessionId,probe.messageId,providerPrivate,input.text,'fixture_model'].join('|')));
  assert.deepEqual(JSON.parse(text),{mockOnly:true,source:'synthetic-acp-v2',readOnly:true,taskId:task.id,groups:[
    {category:'model',name:'模型',choices:[{name:'Initial',current:false},{name:'Changed',current:true}]},
  ]});
  const effort={configId:'depth',name:'深度',category:'thought_level',type:'select',currentValue:'extended',
    options:[{value:'extended',name:'深入'}]};
  probe.optionChange(0,[modelOption('initial'),effort]);
  assert.deepEqual((await get()).groups.map(group=>group.choices),[
    [{name:'Initial',current:true},{name:'Changed',current:false}],[{name:'深入',current:true}],
  ]);
  assert.equal((await request(models,{set:'anything'})).status,404);
  probe.disconnect();
  assert.deepEqual((await get()).groups,[]);
  assert.deepEqual(probe.calls,calls);
});
