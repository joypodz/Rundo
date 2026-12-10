import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {expect,it} from 'vitest';
import {findBundledCodex} from '../../apps/cli/src/commands/codex-login.ts';
import {findInstalledCodexAdapter} from '../../apps/cli/src/commands/try-codex.ts';

it.skipIf(process.getuid===undefined)('discovers the lockfile-installed ACP and its Codex launcher from the workspace bin without starting either',async()=>{
  const home=await realpath(await mkdtemp(join(tmpdir(),'rundo-workspace-adapter-')));
  try{
    const modulePath=fileURLToPath(new URL('../../node_modules/',import.meta.url));
    const adapterRoot=await realpath(join(modulePath,'@agentclientprotocol','codex-acp'));
    const manifest=JSON.parse(await readFile(join(adapterRoot,'package.json'),'utf8')) as {version:string;bin:{'codex-acp':string}};
    expect(manifest.version).toBe('2.13.0');
    const found=await findInstalledCodexAdapter(join(modulePath,'.bin'),home);
    expect(found).toBe(join(adapterRoot,manifest.bin['codex-acp']));
    await expect(findBundledCodex(found!)).resolves.toMatch(/[/\\]node_modules[/\\]@openai[/\\]codex[/\\]bin[/\\]codex\.js$/);
  }finally{await rm(home,{recursive:true,force:true});}
});

it.skipIf(process.getuid===undefined)('uses a verified bundled Codex in status-only mode without invoking the ACP peer',async()=>{
  const home=await realpath(await mkdtemp(join(tmpdir(),'rundo-bundled-login-')));
  try{
    const modules=join(home,'.rundo-adapters','codex','node_modules');
    const adapter=join(modules,'@agentclientprotocol','codex-acp'),codex=join(modules,'@openai','codex');
    const bin=join(modules,'.bin'),peer=join(adapter,'index.js'),entry=join(codex,'bin','codex.js');
    await Promise.all([mkdir(join(codex,'bin'),{recursive:true}),mkdir(adapter,{recursive:true}),mkdir(bin,{recursive:true})]);
    await writeFile(peer,'throw Error("an account check must not start the adapter");');
    await writeFile(join(adapter,'package.json'),JSON.stringify({name:'@agentclientprotocol/codex-acp',bin:{'codex-acp':'index.js'}}));
    await symlink(peer,join(bin,'codex-acp'));
    await writeFile(join(codex,'package.json'),JSON.stringify({name:'@openai/codex',bin:{codex:'bin/codex.js'}}));
    await writeFile(entry,'console.log(JSON.stringify({args:process.argv.slice(2),keyPresent:!!process.env.OPENAI_API_KEY}));');
    expect(await findBundledCodex(peer)).toBe(entry);
    const script=fileURLToPath(new URL('../../scripts/dev.mjs',import.meta.url)),run=promisify(execFile);
    const env={HOME:home,PATH:'',OPENAI_API_KEY:'synthetic-not-forwarded'};
    const {stdout}=await run(process.execPath,[script,'--login-status'],{env});
    expect(JSON.parse(stdout)).toEqual({args:['login','status'],keyPresent:false});
    await expect(run(process.execPath,[script,'--login'],{env})).rejects.toThrow('交互终端');
    await rm(entry);await symlink(peer,entry);
    expect(await findBundledCodex(peer)).toBeUndefined();
  }finally{await rm(home,{recursive:true,force:true});}
});
