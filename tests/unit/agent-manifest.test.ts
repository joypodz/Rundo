import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {test} from 'vitest';
import { fileURLToPath } from 'node:url';
import { AgentManifest } from '../../packages/protocol/src/index.ts';

const cli = fileURLToPath(new URL('../helpers/cli/legacy-preview/main.ts', import.meta.url));
const run = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [cli, 'agent', ...args], {
  cwd, encoding: 'utf8', timeout: 5000, env: { ...process.env, PORT: 'none' },
});
const profile = {
  name: 'example-agent', displayName: '示例 Agent', version: '1.2.3',
  capabilities: { tags: ['review'], supportsSteer: true, costTier: 'medium' },
};
const acp = { ...profile, driver: 'acp', runtime: 'local', entry: 'example-agent --acp' };
const endpoint = { ...profile, driver: 'http-sse', runtime: 'cloud', entry: 'https://example.test/api' };

test('Agent 协议校验驱动与运行端组合，环境变量只收名称', () => {
  assert.deepEqual(AgentManifest.parse(acp).requiredEnv, []);
  assert.equal(AgentManifest.parse({ ...endpoint, requiredEnv: ['EXAMPLE_TOKEN'] }).entry, endpoint.entry);
  assert.ok(AgentManifest.safeParse({ ...endpoint, driver: 'webhook' }).success);
  assert.equal(AgentManifest.parse({...acp,authSchema:{authType:'native-login',checkCommand:'fixture auth',fields:[]}}).authSchema?.authType,'native-login');
  const field={name:'DECLARED_SECRET',kind:'secret',required:true};
  assert.equal(AgentManifest.parse({...endpoint,authSchema:{authType:'api-key',fields:[field]}}).authSchema?.authType,'api-key');
  for (const invalid of [
    {...endpoint,authSchema:{authType:'native-login',fields:[]}},
    {...acp,authSchema:{authType:'native-login',checkCommand:'inspect\nlaunch',fields:[]}},
    {...endpoint,authSchema:{authType:'api-key',fields:[{...field,value:'synthetic'}]}},
    {...endpoint,authSchema:{authType:'bearer-header',fields:[{...field,kind:'url'}]}},
    {...endpoint,authSchema:{authType:'oauth',fields:[field,field]}},
    { ...acp, name: '../../bin' },
    { ...acp, runtime: 'cloud' },
    { ...acp, driver: 'custom-js' },
    { ...acp, requiredEnv: ['KEY=literal-secret'] },
    { ...acp, capabilities: { ...profile.capabilities, tags: ['review', 'review'] } },
    { ...endpoint, entry: 'http://example.test/api' },
    { ...endpoint, entry: 'https://user:secret@example.test/api' },
    { ...endpoint, entry: 'https://example.test/api?token=secret' },
    { ...endpoint, secrets: ['literal-secret'] },
  ]) assert.equal(AgentManifest.safeParse(invalid).success, false);
});

test('真实 CLI 脚手架不覆写文件，离线校验不执行 entry、也不输出命令', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'rundo-manifest-'));
  try {
    const manifest = join(cwd, 'rundo-agent.json');
    assert.equal(run(cwd, 'create', 'test-agent').status, 0);
    const original = await readFile(manifest, 'utf8');
    assert.equal(run(cwd, 'create', 'another-agent').status, 1);
    assert.equal(await readFile(manifest, 'utf8'), original);
    const entry = 'node -e "require(\'fs\').writeFileSync(\'marker\', \'ran\')"';
    await writeFile(manifest, JSON.stringify({ ...acp, entry,
      authSchema:{authType:'native-login',checkCommand:'PRIVATE_CHECK_MARKER',loginGuide:'PRIVATE_GUIDE_MARKER',fields:[]},
    }));
    const validated = run(cwd, 'validate');
    assert.equal(validated.status, 0);
    assert.equal(JSON.parse(validated.stdout).name, 'example-agent');
    assert.deepEqual(JSON.parse(validated.stdout).authPresentation,{authType:'native-login',fields:[]});
    assert.doesNotMatch(validated.stdout, /marker/i);
    await assert.rejects(readFile(join(cwd, 'marker')), { code: 'ENOENT' });
    await writeFile(manifest, ' '.repeat(16 * 1024 + 1));
    const oversized = run(cwd, 'validate');
    assert.equal(oversized.status, 1);
    assert.match(oversized.stderr, /16 KiB/);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('offline registry accepts validated manifests only, never executes or overwrites them', async () => {
  const cwd=await mkdtemp(join(tmpdir(),'rundo-registry-'));
  try{
    const home=join(cwd,'state'),file=join(cwd,'source.json');
    const local=(...args:string[])=>spawnSync(process.execPath,[cli,'agent',...args],{
      cwd,encoding:'utf8',timeout:5000,env:{...process.env,RUNDO_DATA_DIR:home},
    });
    assert.deepEqual(JSON.parse(local('list').stdout),{agents:[]});
    await writeFile(file,JSON.stringify({...acp,entry:'never-executed PRIVATE-MARKER'}));
    const added=local('add',file);
    assert.equal(added.status,0,added.stderr);
    assert.deepEqual(JSON.parse(added.stdout),{registered:acp.name});
    await writeFile(file,JSON.stringify({...acp,capabilities:{...acp.capabilities,tags:['different']}}));
    assert.equal(local('add',file).status,1);
    const list=local('list');
    assert.equal(list.status,0,list.stderr);
    assert.doesNotMatch(list.stdout,/PRIVATE-MARKER|never-executed/);
    assert.deepEqual(JSON.parse(list.stdout).agents[0].capabilities.tags,['review']);
    await writeFile(file,JSON.stringify({...acp,name:'bad-agent',secrets:['literal']}));
    assert.equal(local('add',file).status,1);
    assert.equal(JSON.parse(local('list').stdout).agents.length,1);
  }finally{await rm(cwd,{recursive:true,force:true});}
},20_000);
