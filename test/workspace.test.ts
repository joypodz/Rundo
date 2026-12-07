import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {link,mkdir,mkdtemp,readFile,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const cli=fileURLToPath(new URL('../scripts/rundo.ts',import.meta.url));
test('workspace CLI records explicit directory identity without printing paths or reading content',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-workspace-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const project=join(dir,'project'),store=join(project,'state');
  await mkdir(join(project,'src'),{recursive:true});
  await mkdir(join(project,'.ssh'));
  await writeFile(join(project,'src','sample'), 'private fixture text');
  await writeFile(join(project,'.env.local'), 'private config fixture');
  await writeFile(join(dir,'outside'), 'outside file');
  await symlink(join(dir,'outside'),join(project,'linked'));
  await link(join(dir,'outside'),join(project,'hardlinked'));
  await writeFile(join(project,'.zshrc'),'private configuration');
  const env={...process.env,RUNDO_DATA_DIR:store};
  const run=(...args:string[])=>spawnSync(process.execPath,[cli,'workspace',...args],{cwd:project,env,encoding:'utf8',timeout:5000});
  assert.equal(run('add','home',homedir()).status,1);
  const add=run('add','project','.');
  assert.equal(add.status,0,add.stderr);
  const saved=JSON.parse(add.stdout);
  assert.match(saved.id,/^[a-f0-9-]{36}$/);
  assert.ok(!add.stdout.includes(dir));
  assert.equal(run('add','project','.').status,1);
  assert.deepEqual(JSON.parse(run('check','project').stdout),{...saved,kind:'directory'});
  assert.deepEqual(JSON.parse(run('check','project','src/sample').stdout),{...saved,kind:'file'});
  const read=run('preflight','project','read','src/sample');
  assert.equal(read.status,0,read.stderr);
  assert.deepEqual(JSON.parse(read.stdout),{...saved,kind:'file',decision:'metadata-only'});
  assert.doesNotMatch(read.stdout,/private fixture text/);
  assert.deepEqual(JSON.parse(run('preflight','project','write','src/sample').stdout),
    {...saved,kind:'file',decision:'blocked',reason:'writes-disabled'});
  assert.deepEqual(JSON.parse(run('preflight','project','execute').stdout),{...saved,decision:'blocked',reason:'execution-disabled'});
  assert.equal(run('preflight','project','execute','untrusted-command').status,1);
  assert.equal(await readFile(join(project,'src','sample'),'utf8'),'private fixture text');
  for(const bad of ['hardlinked','.zshrc','.env.local','linked','../outside'])assert.equal(run('preflight','project','read',bad).status,1);
  for(const bad of ['../outside','/etc/passwd','linked','.ssh','.env.local','state','src/../src/sample']){
    const refused=run('check','project',bad);
    assert.equal(refused.status,1,bad);
    assert.doesNotMatch(refused.stderr,/private fixture|outside file/);
  }
  const externalState=join(dir,'state-relocated'),changedEnv={...env,RUNDO_DATA_DIR:externalState};
  await rename(store,externalState);
  await rename(project,join(dir,'old-project'));
  await mkdir(project);
  const changed=spawnSync(process.execPath,[cli,'workspace','check','project'],{cwd:project,env:changedEnv,encoding:'utf8',timeout:5000});
  assert.equal(changed.status,1);
  assert.match(changed.stderr,/已变更/);
});
