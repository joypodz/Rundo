import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { initLocalPreview, previewToken } from '../packages/protocol/src/local-preview.ts';

const cli=fileURLToPath(new URL('../apps/cli/src/main.ts',import.meta.url));
const exec=promisify(execFile);

test('concurrent CLI initialization never prints or replaces a local token',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-init-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const local=join(dir,'data'),env={...process.env,RUNDO_DATA_DIR:local};
  delete (env as NodeJS.ProcessEnv).RUNDO_PREVIEW_TOKEN;
  const init=()=>exec(process.execPath,[cli,'init'],{env,timeout:5000});
  const results=await Promise.all([init(),init()]);
  assert.deepEqual(results.map(r=>JSON.parse(r.stdout).created).sort(),[false,true]);
  const token=await previewToken(env);
  assert.match(token,/^[a-f0-9]{64}$/);
  assert.ok(results.every(r=>!r.stdout.includes(token)));
  assert.deepEqual(JSON.parse((await init()).stdout),{localPreview:true,created:false});
  assert.equal(await readFile(join(local,'local.token'),'utf8'),token+'\n');
  assert.equal((await stat(local)).mode&0o777,0o700);
  assert.equal((await stat(join(local,'local.token'))).mode&0o777,0o600);
});

test('unsafe token permissions and symlinks fail closed and are not overwritten',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-init-unsafe-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const env={RUNDO_DATA_DIR:dir};
  const path=join(dir,'local.token'),other=join(dir,'other');
  const value='a'.repeat(64)+'\n';
  await writeFile(other,value,{mode:0o600});
  await symlink(other,path);
  await assert.rejects(initLocalPreview(env),/符号链接/);
  assert.equal(await readFile(other,'utf8'),value);
  await rm(path);
  await writeFile(path,value,{mode:0o600});
  await chmod(path,0o644);
  await assert.rejects(previewToken(env),/私有/);
  await chmod(dir,0o755);
  await assert.rejects(initLocalPreview(env),/当前用户/);
  assert.equal(await previewToken({...env,RUNDO_PREVIEW_TOKEN:'a'.repeat(32)}),'a'.repeat(32));
  await assert.rejects(previewToken({...env,RUNDO_PREVIEW_TOKEN:'bad'}),/至少 32/);
});
