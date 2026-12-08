import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {chmod,link,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {agentCommand} from '../apps/cli/src/commands/agent.ts';
import {listRegisteredAgents} from '../tests/helpers/protocol/local-preview.ts';
import {WebChannelSource} from '../packages/protocol/src/preview.ts';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';
import {makeApp} from '../tests/helpers/server/legacy-preview/app.ts';
import {ControlPlane} from '../tests/helpers/server/legacy-preview/control-plane.ts';

test('registered Agent declarations are visible in the authorized Web API without commands or endpoints',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-agent-catalog-')),storage=join(dir,'state');
  const env={RUNDO_DATA_DIR:storage},file=join(dir,'ledger.sqlite');
  let db=new Ledger(file);
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const capability={tags:['text'],costTier:'low',supportsSteer:false};
  const first=join(dir,'test.json');
  await writeFile(first,JSON.stringify({
    name:'catalog-agent',displayName:'Fixture',version:'0.1.0',driver:'http-sse',runtime:'cloud',
    entry:'https://example.invalid/must-not-return',requiredEnv:['PRIVATE_AGENT_TEST_TOKEN'],capabilities:capability,
    authSchema:{authType:'api-key',fields:[{name:'PRIVATE_FIELD_NAME',kind:'secret',required:true}]},
  }));
  await agentCommand(['add',first],dir,env);
  const driver=new MockDriver(),owner={tenant:'test',actor:'owner'};
  const web=()=>makeApp(new ControlPlane(db,driver,'preview-mock',()=>60_000,true),req=>req.headers.get('authorization')==='Bearer test'?owner:undefined,
    undefined,undefined,undefined,false,undefined,false,false,undefined,undefined,undefined,false,undefined,
    ()=>listRegisteredAgents(storage));
  const app=web();
  assert.equal((await app.request('/v1/mock/agents')).status,401);
  const response=await app.request('/v1/mock/agents',{headers:{authorization:'Bearer test'}});
  assert.equal(response.status,200);
  const raw=await response.text();
  assert.doesNotMatch(raw,/example.invalid|PRIVATE_AGENT_TEST_TOKEN|PRIVATE_FIELD_NAME|must-not-return/);
  assert.deepEqual(JSON.parse(raw),{agents:[{name:'catalog-agent',driver:'http-sse',runtime:'cloud',
    capabilities:capability,authPresentation:{authType:'api-key',fields:[{kind:'secret',required:true}]}}],declarationOnly:true,executionEnabled:false});
  if(process.platform!=='win32'){
    const registered=join(storage,'agents','catalog-agent.json');
    const disallowed=async()=>{
      const invalid=await app.request('/v1/mock/agents',{headers:{authorization:'Bearer test'}});
      assert.equal(invalid.status,503);
      assert.deepEqual(await invalid.json(),{error:'本机 Agent 清单无法安全读取'});
    };
    await chmod(registered,0o644);
    await disallowed();
    await chmod(registered,0o600);
    const alias=join(dir,'outside-hardlink.json');
    await link(registered,alias);
    await disallowed();
    await rm(alias);
    const linked=join(storage,'agents','not-followed.json');
    await symlink(first,linked);
    await disallowed();
    await rm(linked);
    assert.equal((await app.request('/v1/mock/agents',{headers:{authorization:'Bearer test'}})).status,200);
  }
  const headers={authorization:'Bearer test','content-type':'application/json'};
  const body={requestId:randomUUID(),prompt:'local Mock fixture',mode:'direct',agent:'catalog-agent'};
  const route='/v1/mock/web-referenced-task';
  const post=(value:unknown)=>web().request(route,{method:'POST',headers,body:JSON.stringify(value)});
  assert.equal((await post({...body,agent:'absent'})).status,409);
  assert.equal((await post({...body,projectId:'fixture'})).status,400);
  const spoof=await app.request('/v1/tasks',{method:'POST',headers,body:JSON.stringify({
    ...WebChannelSource,messageId:'rundo:web-reference:'+body.requestId,text:body.prompt})});
  assert.equal(spoof.status,409);
  const accepted=await post(body);assert.equal(accepted.status,201);
  const {task}=await accepted.json() as {task:{id:string;agentPreference:string;mode:string;driverId:string}};
  assert.equal(task.agentPreference,'catalog-agent');
  assert.equal(task.mode,'direct');
  assert.equal(task.driverId,'preview-mock');
  assert.equal(db.get(owner,task.id)?.approval?.state,'pending');
  assert.equal(db.get({...owner,actor:'unrelated'},task.id),undefined);
  db.close();db=new Ledger(file);
  const repeat=await post(body);assert.equal(repeat.status,200);
  assert.equal((await repeat.json() as {task:{id:string}}).task.id,task.id);
  assert.equal((await post({...body,mode:'manual'})).status,409);
  assert.equal(db.get(owner,task.id)?.agentPreference,'catalog-agent');
  assert.equal(driver.starts,0);
});
