import {chmod,mkdir,mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {resolveDevCodexAdapter} from '../../scripts/dev-codex-adapter.ts';

it.skipIf(!process.getuid)('requires the project-declared pin and both installed artifacts; never uses a broken workspace installation as a reason to run legacy',async()=>{
  const base=await realpath(await mkdtemp(join(tmpdir(),'rundo-dev-priority-')));
  const repo=join(base,'repo'),home=join(base,'user'),bin=join(repo,'node_modules','.bin'),pkg='@agentclientprotocol/codex-acp';
  const old=join(home,'.rundo-adapters','codex','node_modules',pkg),dep=join(repo,'node_modules',pkg),shim=join(bin,'codex-acp');
  const manifest=(version:string)=>JSON.stringify({name:pkg,version,bin:{'codex-acp':'index.js'}});
  try{
    await mkdir(bin,{recursive:true});await mkdir(old,{recursive:true});
    await writeFile(join(old,'package.json'),manifest('0.1.0'));await writeFile(join(old,'index.js'),'throw Error()');
    await writeFile(join(repo,'package.json'),JSON.stringify({devDependencies:{[pkg]:'2.13.0'}}));
    const lookup=()=>resolveDevCodexAdapter(bin,home,repo);
    expect(await lookup()).toMatchObject({entry:join(old,'index.js'),source:'legacy'});
    await mkdir(dep,{recursive:true});await writeFile(join(dep,'package.json'),manifest('1.0.0'));await writeFile(join(dep,'index.js'),'throw Error()');
    await expect(lookup()).rejects.toThrow('frozen-lockfile');
    await writeFile(shim,'not executed',{mode:0o700});
    await expect(lookup()).rejects.toThrow('frozen-lockfile');
    await writeFile(join(dep,'package.json'),manifest('2.13.0'));
    expect(await lookup()).toEqual({entry:join(dep,'index.js'),source:'workspace',version:'2.13.0'});
    // A direct executable invocation with no repo bin deliberately keeps legacy discovery.
    expect((await resolveDevCodexAdapter('',home,repo))?.entry).toBe(join(old,'index.js'));
    await chmod(shim,0o666);await expect(lookup()).rejects.toThrow('frozen-lockfile');
    await rm(shim);await symlink(join(old,'index.js'),shim);await expect(lookup()).rejects.toThrow('frozen-lockfile');
    await rm(shim);await rm(dep,{recursive:true});await symlink(join(base,'missing'),dep);
    await expect(lookup()).rejects.toThrow('没有改用旧的私有安装');
  }finally{await rm(base,{recursive:true,force:true});}
});
