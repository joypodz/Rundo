import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {copyFile,lstat,mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

const run=promisify(execFile);
const distribution=new URL('../apps/cli/dist/',import.meta.url);
assert.deepEqual((await readdir(distribution)).sort(),['package.json','rundo.mjs']);
const manifest=JSON.parse(await readFile(new URL('package.json',distribution),'utf8'));
assert.deepEqual(manifest.bin,{rundo:'./rundo.mjs'});
assert.equal(manifest.private,true);
assert.equal(manifest.dependencies,undefined);
const bundled=new URL('rundo.mjs',distribution);
const info=await lstat(bundled);
assert.ok(info.size>0&&info.size<=500_000);
const root=await mkdtemp(join(tmpdir(),'rundo-compiled-cli-'));
try{
  const entry=join(root,'rundo.mjs'),config=join(root,'.rundo');
  await copyFile(bundled,entry);
  const cli=(...args:string[])=>run(process.execPath,[entry,...args],{
    cwd:root,env:{HOME:root,PATH:'',NODE_PATH:'',RUNDO_DAEMON_DIR:config},timeout:5000,
  });
  assert.match((await cli('--help')).stdout,/daemon status/);
  await assert.rejects(cli('pair','mock','issue','node-one'));
  const {agents}=JSON.parse((await cli('agent','catalog')).stdout);
  assert.deepEqual(agents.map((agent:{name:string})=>agent.name),['qoder','codex','claude-code']);
  const planned=JSON.parse((await cli('agent','plan','codex')).stdout);
  assert.equal(planned.available,false);
  assert.equal(planned.authStatus,'not-checked');
  if(process.platform!=='win32'){
    const initialized=JSON.parse((await cli('init')).stdout);
    assert.deepEqual(initialized,{ready:true,created:true});
    assert.equal((await lstat(join(config,'local.token'))).mode&0o777,0o600);
    const second=JSON.parse((await cli('init')).stdout);
    assert.deepEqual(second,{ready:true,created:false});
  }
  await assert.rejects(cli('agent','install','codex','npm'),/交互终端确认/);
  console.log(JSON.stringify({esm:true,productionGraph:true,bytes:info.size,externalInstall:false}));
}finally{await rm(root,{recursive:true,force:true});}
