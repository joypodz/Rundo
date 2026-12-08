import {execFile} from 'node:child_process';
import {chmod,copyFile,mkdir,mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {expect,it} from 'vitest';

const run=promisify(execFile);
const entry=fileURLToPath(new URL('../../apps/server/src/production-plugin-cli.ts',import.meta.url));
const cli=(root?:string)=>run(process.execPath,[entry,'--inspect-trusted'],{timeout:5_000,
  env:root===undefined?{}:{RUNDO_PLUGINS_DIR:root}});

it('is disabled by default and the real inspection entry loads only scoped metadata',async()=>{
  expect(JSON.parse((await cli()).stdout)).toEqual({apiVersion:1,registrations:[]});
  if(process.platform==='win32')return;
  const dir=await realpath(await mkdtemp(join(tmpdir(),'rundo-plugin-inspect-')));
  try{
    await copyFile(new URL('../helpers/plugins/demo.mjs',import.meta.url),join(dir,'demo.mjs'));
    const out=await cli(dir);
    expect(out.stderr).toBe('');
    expect(JSON.parse(out.stdout)).toEqual({apiVersion:1,registrations:[
      {pluginId:'demo',kind:'driver',name:'operator',id:'demo:operator'},
      {pluginId:'demo',kind:'channel',name:'inbound',id:'demo:inbound'},
      {pluginId:'demo',kind:'sandbox',name:'isolated',id:'demo:isolated'},
      {pluginId:'demo',kind:'auth',name:'session',id:'demo:session'},
    ]});
  }finally{await rm(dir,{force:true,recursive:true});}
});

it.skipIf(process.platform==='win32')('does not evaluate modules when discovery encounters links or mutable permissions',async()=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'rundo-plugin-reject-')));
  const marker=join(dir,'evaluated'),fixture=join(dir,'first.mjs');
  try{
    await writeFile(fixture,'import {writeFileSync} from "node:fs"; writeFileSync('+JSON.stringify(marker)+',"bad"); export default {};',{mode:0o600});
    await symlink(fixture,join(dir,'other.mjs'));
    await expect(cli(dir)).rejects.toThrow('无法加载可信扩展');
    await rm(join(dir,'other.mjs'));
    await chmod(fixture,0o666);
    await expect(cli(dir)).rejects.toThrow('无法加载可信扩展');
    await expect(rm(marker)).rejects.toMatchObject({code:'ENOENT'});
  }finally{await rm(dir,{force:true,recursive:true});}
});

it.skipIf(process.platform==='win32')('rejects a private directory under a replaceable ancestor',async()=>{
  const parent=await realpath(await mkdtemp(join(tmpdir(),'rundo-plugin-shared-'))),dir=join(parent,'private');
  const marker=join(parent,'evaluated');
  try{
    await mkdir(dir,{mode:0o700});
    await writeFile(join(dir,'demo.mjs'),'import {writeFileSync} from "node:fs"; writeFileSync('+JSON.stringify(marker)+',"bad"); export default {};',{mode:0o600});
    await chmod(parent,0o777);
    await expect(cli(dir)).rejects.toThrow('无法加载可信扩展');
    await expect(rm(marker)).rejects.toMatchObject({code:'ENOENT'});
  }finally{await rm(parent,{force:true,recursive:true});}
});
