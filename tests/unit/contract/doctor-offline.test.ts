import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const cli=fileURLToPath(new URL('../../../tests/helpers/rundo-preview-cli.ts',import.meta.url));
test('offline doctor detects fixed PATH entries without executing them or leaking paths',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-doctor-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const bin=join(dir,'bin'),marker=join(dir,'ran');await mkdir(bin);
  const command=(name:string)=>join(bin,name+(process.platform==='win32'?'.exe':''));
  await writeFile(command('codex'),'#!/bin/sh\ntouch "'+marker+'"\n',{mode:0o700});
  await mkdir(command('claude'));
  await writeFile(command('gemini'),'not executable',{mode:0o600});
  const env={...process.env,PORT:'invalid-offline',RUNDO_PREVIEW_TOKEN:'c'.repeat(64),
    PATH:['',bin,bin,'relative'].join(delimiter)};
  const probe=spawnSync(process.execPath,[cli,'doctor','--offline'],{cwd:dir,env,encoding:'utf8',timeout:5000});
  assert.equal(probe.status,0,probe.stderr);
  assert.equal(probe.stdout.includes(dir),false);
  assert.equal(probe.stdout.includes(env.RUNDO_PREVIEW_TOKEN),false);
  const result=JSON.parse(probe.stdout);
  assert.equal(result.localCredentials,'ready');
  assert.deepEqual(result.detected.map((item:{name:string})=>item.name),['codex','claude','gemini','qoder']);
  assert.equal(result.detected[0].found,true);
  assert.equal(result.detected[1].found,false);
  if(process.platform!=='win32')assert.equal(result.detected[2].found,false);
  assert.equal(result.detected[3].found,false);
  await assert.rejects(stat(marker));
});
