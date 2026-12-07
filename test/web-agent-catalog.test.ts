import assert from 'node:assert/strict';
import {chmod,link,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {agentCommand} from '../apps/cli/src/commands/agent.ts';
import {listRegisteredAgents} from '../packages/protocol/src/local-preview.ts';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../packages/agent-drivers/src/mock.ts';
import {makeApp} from '../apps/server/src/app.ts';
import {ControlPlane} from '../apps/server/src/control-plane.ts';

test('registered Agent declarations are visible in the authorized Web API without commands or endpoints',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-agent-catalog-')),storage=join(dir,'state');
  const env={RUNDO_DATA_DIR:storage},db=new Ledger(':memory:');
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const capability={tags:['text'],costTier:'low',supportsSteer:false};
  const first=join(dir,'test.json');
  await writeFile(first,JSON.stringify({
    name:'catalog-agent',displayName:'Fixture',version:'0.1.0',driver:'http-sse',runtime:'cloud',
    entry:'https://example.invalid/must-not-return',requiredEnv:['PRIVATE_AGENT_TEST_TOKEN'],capabilities:capability,
  }));
  await agentCommand(['add',first],dir,env);
  const driver=new MockDriver(),owner={tenant:'test',actor:'owner'};
  const app=makeApp(new ControlPlane(db,driver,'preview-mock'),req=>req.headers.get('authorization')==='Bearer test'?owner:undefined,
    undefined,undefined,undefined,false,undefined,false,false,undefined,undefined,undefined,false,undefined,
    ()=>listRegisteredAgents(storage));
  assert.equal((await app.request('/v1/mock/agents')).status,401);
  const response=await app.request('/v1/mock/agents',{headers:{authorization:'Bearer test'}});
  assert.equal(response.status,200);
  const raw=await response.text();
  assert.doesNotMatch(raw,/example.invalid|PRIVATE_AGENT_TEST_TOKEN|must-not-return/);
  assert.deepEqual(JSON.parse(raw),{agents:[{name:'catalog-agent',driver:'http-sse',runtime:'cloud',
    capabilities:capability}],declarationOnly:true,executionEnabled:false});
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
  assert.equal(driver.starts,0);
});
