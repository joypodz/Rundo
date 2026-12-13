import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFile,spawnSync} from 'node:child_process';
import {copyFile,lstat,mkdtemp,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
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
const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-compiled-cli-')));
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
    await assert.rejects(cli('up','--web'),/需要已安装依赖的 Rundo 源码目录|支持 macOS 和 Linux/);
    const initialized=JSON.parse((await cli('init')).stdout);
    assert.deepEqual(initialized,{ready:true,created:true});
    assert.equal((await lstat(join(config,'local.token'))).mode&0o777,0o600);
    const second=JSON.parse((await cli('init')).stdout);
    assert.deepEqual(second,{ready:true,created:false});
    const fixture=join(root,'fixture-plugin.mjs'),approved=join(root,'approved-plugin.json');
    if(process.platform==='linux'||process.platform==='darwin'){
      const localHome=join(root,'codex-web'),adapter=join(root,'fixture-adapter.mjs');
      await writeFile(adapter,"throw Error('initialization must not start the adapter');",{flag:'wx',mode:0o600});
      const workspace=await mkdtemp(join(root,'work-'));
      await assert.rejects(run(process.execPath,[entry,'init','--web-codex',root,adapter],{
        cwd:root,env:{HOME:root,PATH:'',NODE_PATH:'',RUNDO_HOME:localHome},timeout:5000,
      }),/独立的 RUNDO_HOME/);
      const setup=()=>run(process.execPath,[entry,'init','--web-codex',workspace,adapter],{
        cwd:root,env:{HOME:root,PATH:'',NODE_PATH:'',RUNDO_HOME:localHome},timeout:5000,
      });
      assert.deepEqual(JSON.parse((await setup()).stdout),{ready:true,config:'server.json',agent:'codex',started:false});
      const created=JSON.parse(await readFile(join(localHome,'server.json'),'utf8'));
      assert.equal(created.directory,localHome);
      assert.deepEqual(created.agent.args,[adapter]);
      assert.equal((await lstat(join(localHome,'server.json'))).mode&0o777,0o600);
      await assert.rejects(setup(),/没有覆盖/);
    }

    const plugin="process.on('message',({id,prompt})=>process.send({v:1,id,text:'echo '+prompt}));";
    await writeFile(fixture,plugin,{flag:'wx',mode:0o600});
    await writeFile(approved,JSON.stringify({root,entry:fixture,sha256:createHash('sha256').update(plugin).digest('hex')}),
      {flag:'wx',mode:0o600});
    await assert.rejects(cli('plugin','run',approved),/可信插件配置/);
    const result=spawnSync(process.execPath,[entry,'plugin','run',approved,'--trusted-local'],{
      cwd:root,env:{HOME:root,PATH:'',NODE_PATH:''},input:'fixture input',encoding:'utf8',timeout:5000,
    });
    assert.equal(result.status,0);
    assert.deepEqual(JSON.parse(result.stdout),{text:'echo fixture input'});
  }
  await assert.rejects(cli('agent','install','codex','npm'),/交互终端确认/);
  await assert.rejects(cli('init','--interactive'),/交互初始化需要终端/);
  await assert.rejects(cli('agent','add','--builtin','codex','--install','npm'),/交互终端确认/);
  console.log(JSON.stringify({esm:true,productionGraph:true,bytes:info.size,externalInstall:false}));
}finally{await rm(root,{recursive:true,force:true});}
