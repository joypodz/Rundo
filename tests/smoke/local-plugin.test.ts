import {createHash} from 'node:crypto';
import {mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {runTrustedLocalPlugin} from '../../packages/agent-drivers/src/node/local-plugin.ts';

function digest(source:string){return createHash('sha256').update(source).digest('hex');}
it.skipIf(process.platform==='win32')('forks only approved bytes with bounded, scoped IPC and no inherited credentials',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-trusted-plugin-test-')));
  const entry=join(root,'plugin.mjs'),alias=join(root,'alias.mjs');
  const source=`process.on('message',({id,prompt})=>{
    process.send({v:1,id,text:JSON.stringify({prompt,isolated:!process.env.PATH,inChild:process.send!==undefined})});
  });`;
  let active=true;
  const binding={root,entry,sha256:digest(source),active:()=>active};
  try{
    await writeFile(entry,source);await symlink(entry,alias);
    expect(JSON.parse(await runTrustedLocalPlugin(binding,'fixture'))).toEqual({prompt:'fixture',isolated:true,inChild:true});
    await expect(runTrustedLocalPlugin({...binding,entry:alias},'fixture')).rejects.toThrow('本机插件不可用');
    await expect(runTrustedLocalPlugin({...binding,sha256:'0'.repeat(64)},'fixture')).rejects.toThrow('本机插件不可用');
    await expect(runTrustedLocalPlugin(binding,'x'.repeat(8193))).rejects.toThrow('本机插件不可用');
    await writeFile(entry,source+'\n// changed');
    await expect(runTrustedLocalPlugin(binding,'fixture')).rejects.toThrow('本机插件不可用');
    active=false;
    await expect(runTrustedLocalPlugin(binding,'fixture')).rejects.toThrow('本机插件不可用');
  }finally{await rm(root,{recursive:true,force:true});}
});

it.skipIf(process.platform==='win32')('rejects malformed replies, child crashes or no reply',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-trusted-plugin-fail-'))),entry=join(root,'plugin.cjs');
  try{
    for(const source of [
      "process.on('message',()=>process.send({v:1,id:'another-call',text:'rejected'}));",
      "process.on('message',({id})=>process.send({v:1,id,text:'x'.repeat(8193)}));",
      "process.on('message',()=>process.exit(9));",
      "process.on('message',()=>{});",
    ]){
      await writeFile(entry,source);
      await expect(runTrustedLocalPlugin({root,entry,sha256:digest(source),active:()=>true},'fixture',300))
        .rejects.toThrow('本机插件不可用');
    }
  }finally{await rm(root,{recursive:true,force:true});}
});

it.skipIf(process.platform==='win32')('requires the explicit local CLI flag and a private operator-owned config',async()=>{
  const {pluginCommand}=await import('../../apps/cli/src/commands/plugin.ts');
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-trusted-plugin-cli-')));
  const entry=join(root,'plugin.mjs'),config=join(root,'approval.json');
  const source="process.on('message',({id,prompt})=>process.send({v:1,id,text:prompt+' verified'}));";
  async function* input(){yield Buffer.from('fixture stdin');}
  try{
    await writeFile(entry,source);
    await writeFile(config,JSON.stringify({root,entry,sha256:digest(source)}),{mode:0o600});
    await expect(pluginCommand(['run',config],input())).rejects.toThrow('可信插件配置');
    await expect(pluginCommand(['run',config,'--trusted-local'],input())).resolves.toEqual({text:'fixture stdin verified'});
    const manifest={name:'fixture-plugin',displayName:'Fixture',version:'1.0.0',driver:'local-js',runtime:'local',
      entry:'plugin.mjs',sha256:digest(source),capabilities:{tags:['test'],supportsSteer:false,costTier:'low'}};
    await writeFile(config,JSON.stringify({root,manifest:{...manifest,entry:'../plugin.mjs'}}),{mode:0o600});
    await expect(pluginCommand(['run',config,'--trusted-local'],input())).rejects.toThrow('可信插件配置');
    await writeFile(config,JSON.stringify({root,manifest}),{mode:0o600});
    await expect(pluginCommand(['run',config,'--trusted-local'],input())).resolves.toEqual({text:'fixture stdin verified'});
    const {chmod}=await import('node:fs/promises');await chmod(config,0o644);
    await expect(pluginCommand(['run',config,'--trusted-local'],input())).rejects.toThrow('可信插件配置');
  }finally{await rm(root,{recursive:true,force:true});}
});
