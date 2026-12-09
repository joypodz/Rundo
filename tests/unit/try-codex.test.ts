import {mkdir,mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {expect,it} from 'vitest';
import {findInstalledCodexAdapter} from '../../apps/cli/src/commands/try-codex.ts';

it.skipIf(process.getuid===undefined)('discovers the expected npm bin, not an arbitrary similarly named program',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-adapter-find-')));
  try{
    const dist=join(root,'node_modules','@agentclientprotocol','codex-acp','dist');
    const bin=join(root,'bin'),wrong=join(root,'wrong');
    await mkdir(dist,{recursive:true,mode:0o700});await mkdir(bin);await mkdir(wrong);
    await writeFile(join(wrong,'codex-acp'),'throw Error("wrong command");',{mode:0o755});
    const entry=join(dist,'index.js');
    await writeFile(entry,'throw Error("discovery must not run it");',{mode:0o755});
    await symlink(entry,join(bin,'codex-acp'));
    expect(await findInstalledCodexAdapter(wrong)).toBeUndefined();
    const manifest=join(dist,'..','package.json');
    await writeFile(manifest,JSON.stringify({name:'@agentclientprotocol/codex-acp',bin:{'codex-acp':'dist/wrong.js'}}));
    expect(await findInstalledCodexAdapter(bin)).toBeUndefined();
    await writeFile(manifest,JSON.stringify({name:'@agentclientprotocol/codex-acp',bin:{'codex-acp':'dist/index.js'}}));
    expect(await findInstalledCodexAdapter(['.','',wrong,bin].join(delimiter))).toBe(entry);
  }finally{await rm(root,{recursive:true,force:true});}
});

it.skipIf(process.getuid===undefined)('finds an explicitly installed home-prefix adapter without modifying PATH',async()=>{
  const home=await realpath(await mkdtemp(join(tmpdir(),'rundo-home-adapter-')));
  try{
    const modules=join(home,'.rundo-adapters','codex','node_modules');
    const packageRoot=join(modules,'@agentclientprotocol','codex-acp'),bin=join(modules,'.bin');
    await mkdir(packageRoot,{recursive:true,mode:0o700});
    await mkdir(bin);
    const entry=join(packageRoot,'index.js');
    await writeFile(entry,'throw Error("discovery must not start it");');
    await writeFile(join(packageRoot,'package.json'),JSON.stringify({name:'@agentclientprotocol/codex-acp',bin:{'codex-acp':'index.js'}}));
    await writeFile(join(bin,'codex-acp'),'exit 7 # synthetic pnpm shim, must never run');
    expect(await findInstalledCodexAdapter('',home)).toBe(entry);
  }finally{await rm(home,{recursive:true,force:true});}
});
