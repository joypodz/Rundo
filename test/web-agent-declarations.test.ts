import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';
import {mockWebAgentDeclarations} from '../tests/helpers/server/legacy-preview/web-agent-catalog.ts';

const path='/v1/mock/web-agent-declarations';
const manifest={name:'fixture-declaration',displayName:'Do not copy display sentinel',version:'1.0.0',
  driver:'acp',runtime:'local',entry:'do-not-run-entry',requiredEnv:['DISCARD_ENV_NAME'],
  authSchema:{authType:'native-login',checkCommand:'do-not-run-check',loginGuide:'discard login guide',fields:[]},
  capabilities:{tags:['mock'],costTier:'low',supportsSteer:false}};
const post=(body:object,authorization='owner')=>({method:'POST',body:JSON.stringify(body),headers:{'content-type':'application/json',authorization}});
const preview=(app:ReturnType<typeof makeApp>,value=manifest,token='owner')=>
  app.request(path+'/preview',post({manifest:JSON.stringify(value)},token));
const auth=(r:Request)=>{const value=r.headers.get('authorization');return value?{tenant:'fixture',actor:value}:undefined;};

test('Web declaration is owner-scoped, previewed before save, and remains inert across restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'web-mock-declaration-')),file=join(dir,'ledger.sqlite');
  let ledger=new Ledger(file);t.after(async()=>{ledger.close();await rm(dir,{recursive:true,force:true});});
  const driver=new MockDriver();
  const app=()=>makeApp(new ControlPlane(ledger,driver,'preview-mock'),auth,
    undefined,undefined,undefined,false,undefined,false,false,undefined,undefined,undefined,false,undefined,
    async()=>[]);
  const first=app();
  assert.equal((await preview(first,manifest,'')).status,401);
  assert.equal((await preview(first,{...manifest,...{secretValue:'do-not-copy'}})).status,400);
  assert.equal((await first.request(path+'/preview',post({manifest:JSON.stringify({
    ...manifest,runtime:'cloud',driver:'http-sse',entry:'https://invalid.example',authSchema:undefined,
  })}))).status,400);
  const result=await (await preview(first)).json() as {previewId:string;agents:unknown[]};
  assert.equal(result.agents.length,1);
  assert.doesNotMatch(JSON.stringify(result),/sentinel|do-not-run|DISCARD_ENV_NAME|login guide/i);
  const read=(target=first,token='owner')=>target.request(path,{headers:{authorization:token}});
  assert.deepEqual((await (await read()).json() as {agents:unknown[]}).agents,[]);
  assert.equal((await first.request(path+'/save',post({previewId:result.previewId},'other'))).status,404);
  assert.equal((await first.request(path+'/save',post({previewId:randomUUID()}))).status,404);
  assert.equal((await first.request(path+'/save',post({previewId:result.previewId}))).status,201);
  assert.equal((await first.request(path+'/save',post({previewId:result.previewId}))).status,200);
  const changed=await (await preview(first,{...manifest,capabilities:{...manifest.capabilities,tags:['different']}})).json() as {previewId:string};
  assert.equal((await first.request(path+'/save',post({previewId:changed.previewId}))).status,409);
  assert.deepEqual((await (await read(first,'other')).json() as {agents:unknown[]}).agents,[]);
  assert.equal(driver.starts,0);
  ledger.close();
  const db=new DatabaseSync(file);
  try{
    const row=db.prepare('SELECT declaration FROM mock_web_agent_declarations').get();
    assert.doesNotMatch(String(row?.declaration),/entry|requiredEnv|authSchema|sentinel/);
  }finally{db.close();}
  ledger=new Ledger(file);
  const second=app();
  assert.deepEqual((await (await read(second)).json() as {agents:unknown[]}).agents,result.agents);
  const catalog=await second.request('/v1/mock/agents',{headers:{authorization:'owner'}});
  assert.deepEqual((await catalog.json() as {agents:unknown[]}).agents,[]);
  assert.equal((await second.request('/v1/mock/web-referenced-task',post({
    requestId:randomUUID(),prompt:'fixture task',mode:'direct',agent:manifest.name,
  }))).status,409);
});

test('old Web declaration previews expire and do not reserve persisted slots',async t=>{
  const ledger=new Ledger(':memory:');t.after(()=>ledger.close());
  let now=1_000;
  const app=mockWebAgentDeclarations(()=>({tenant:'t',actor:'a'}),ledger,()=>now);
  const saved=await app.request(path+'/preview',post({manifest:JSON.stringify(manifest)}));
  assert.equal(saved.status,200);
  const {previewId}=await saved.json() as {previewId:string};
  now+=300_000;
  assert.equal((await app.request(path+'/save',post({previewId}))).status,404);
  assert.deepEqual(ledger.mockWebAgentDeclarations({tenant:'t',actor:'a'}),[]);
});
