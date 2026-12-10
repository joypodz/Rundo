import {chmod,mkdtemp,mkdir,readdir,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import {installPrivateCodexAdapter,selectCodexAdapter,trustedPnpm} from '../../apps/cli/src/commands/codex-adapter-install.ts';

it.skipIf(process.getuid===undefined)('distinguishes an installed but unsuitable package-manager entry from a missing pnpm',async()=>{
  const home=await realpath(await mkdtemp(join(tmpdir(),'rundo-pnpm-entry-')));
  try{
    const bin=join(home,'pnpm','bin'),entry=join(bin,'pnpm.cjs');
    await mkdir(bin,{recursive:true});
    await expect(trustedPnpm(entry)).rejects.toThrow(/无法核对.*手动安装 ACP 适配器/);
    await writeFile(entry,'throw Error("must not execute")');
    const manifest=join(home,'pnpm','package.json');
    await writeFile(manifest,JSON.stringify({name:'pnpm',version:'11.25.0'}));
    await expect(trustedPnpm(entry)).resolves.toMatchObject({entry});
    await chmod(bin,0o775);
    await expect(trustedPnpm(entry)).rejects.toThrow(/上级目录.*写权限.*--adapter/);
    await chmod(bin,0o755);await writeFile(manifest,JSON.stringify({name:'pnpm',version:'11.24.0'}));
    await expect(trustedPnpm(entry)).rejects.toThrow(/要求的 pnpm 11.25.0/);
  }finally{await rm(home,{recursive:true,force:true});}
});

it('does not offer or install another package when a selected or discovered adapter exists',async()=>{
  const port={find:vi.fn(async()=>'/fixture/installed'),confirm:vi.fn(async()=>true),install:vi.fn(async()=>{})};
  await expect(selectCodexAdapter('/fixture/chosen',port)).resolves.toBe('/fixture/chosen');
  expect(port.find).not.toHaveBeenCalled();
  await expect(selectCodexAdapter(undefined,port)).resolves.toBe('/fixture/installed');
  expect(port.confirm).not.toHaveBeenCalled();
  expect(port.install).not.toHaveBeenCalled();
});

it('never installs without an affirmative response and rechecks the result when accepted',async()=>{
  let approved=false,installed=false;
  const port={find:vi.fn(async()=>installed?'/fixture/installed':undefined),confirm:vi.fn(async()=>approved),
    install:vi.fn(async()=>{installed=true;})};
  await expect(selectCodexAdapter(undefined,port)).resolves.toBeUndefined();
  expect(port.install).not.toHaveBeenCalled();
  approved=true;
  await expect(selectCodexAdapter(undefined,port)).resolves.toBe('/fixture/installed');
  expect(port.install).toHaveBeenCalledTimes(1);
});

it.skipIf(process.getuid===undefined)('pins official pnpm package args, publishes only a validated staging directory and never overwrites',async()=>{
  const home=await realpath(await mkdtemp(join(tmpdir(),'rundo-adapter-install-')));
  try{
    const regular=join(home,'.rundo');await mkdir(regular);
    const saved=join(regular,'server.json');await writeFile(saved,'must not be modified');
    const run=vi.fn(async(directory:string,args:readonly string[])=>{
      expect(args).toEqual(['--dir',directory,'add','--save-exact','--ignore-scripts','--ignore-workspace',
        '--config.node-linker=hoisted','--config.enable-global-virtual-store=false',
        '--registry=https://registry.npmjs.org/','--fetch-retries=0','@agentclientprotocol/codex-acp']);
      await writeFile(join(directory,'synthetic-marker'),'synthetic install only');
    });
    await expect(installPrivateCodexAdapter(home,{run,validate:async()=>false})).rejects.toThrow();
    expect(await readdir(join(home,'.rundo-adapters'))).toEqual([]);
    await installPrivateCodexAdapter(home,{run,validate:async()=>true});
    const published=join(home,'.rundo-adapters','codex','synthetic-marker');
    expect(await readFile(published,'utf8')).toBe('synthetic install only');
    await expect(installPrivateCodexAdapter(home,{run,validate:async()=>true})).rejects.toThrow('没有覆盖');
    expect(run).toHaveBeenCalledTimes(2);
    expect(await readFile(saved,'utf8')).toBe('must not be modified');
  }finally{await rm(home,{recursive:true,force:true});}
});
