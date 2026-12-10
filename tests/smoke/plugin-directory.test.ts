import {execFile} from 'node:child_process';
import {chmod,copyFile,mkdir,mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises';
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

it.skipIf(process.platform==='win32')('inspects in a different PID without inheriting the service environment or calling registered methods',async()=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'rundo-plugin-pid-'))),marker=join(dir,'events');
  try{
    await writeFile(join(dir,'demo.mjs'),`import {appendFileSync} from 'node:fs';
const log=label=>appendFileSync(${JSON.stringify(marker)},JSON.stringify({label,pid:process.pid,parent:process.ppid,
  inherited:!!process.env.RUNDO_INVENTORY_SENTINEL||!!process.env.RUNDO_PLUGINS_DIR,cwd:process.cwd(),ipc:process.connected===true})+'\\n');
log('import');console.log('private module diagnostic');
export default {id:'demo',apiVersion:1,setup(c){log('setup');c.registerAuthProvider('only',{authenticate(){log('auth');return null;}});}};`);
    const cmd=run(process.execPath,[entry,'--inspect-trusted'],{cwd:dir,timeout:10_000,
      env:{RUNDO_PLUGINS_DIR:dir,RUNDO_INVENTORY_SENTINEL:'private'}});
    const {stdout,stderr}=await cmd;
    expect(JSON.parse(stdout).registrations).toEqual([{kind:'auth',name:'only',pluginId:'demo',id:'demo:only'}]);
    expect(stderr).toBe('');expect(stdout).not.toContain('private module diagnostic');
    const [first,second,...other]=(await readFile(marker,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
    expect(other).toEqual([]);expect(first).toMatchObject({label:'import',inherited:false,ipc:false,parent:cmd.child.pid});
    expect(second).toEqual({...first,label:'setup'});expect(first.pid).not.toBe(cmd.child.pid);
    expect(first.cwd).not.toBe(dir);await expect(realpath(first.cwd)).rejects.toMatchObject({code:'ENOENT'});
  }finally{await rm(dir,{force:true,recursive:true});}
});

it.skipIf(process.platform==='win32')('bounds hung trusted setup and returns the normal redacted inspection failure',async()=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'rundo-inventory-timeout-'))),marker=join(dir,'worker');
  try{
    await writeFile(join(dir,'stalled.mjs'),`import {writeFileSync} from 'node:fs';export default {id:'stalled',apiVersion:1,
      async setup(){writeFileSync(${JSON.stringify(marker)},JSON.stringify({pid:process.pid,cwd:process.cwd()}));setInterval(()=>{},1000);await new Promise(()=>{});}};`);
    const command=run(process.execPath,[entry,'--inspect-trusted'],{env:{RUNDO_PLUGINS_DIR:dir},timeout:15_000});
    await expect(command).rejects.toMatchObject({code:1,killed:false,stdout:'',stderr:'无法加载可信扩展；请检查版本、声明和目录权限。\n'});
    const {pid,cwd}=JSON.parse(await readFile(marker,'utf8'));
    expect(pid).not.toBe(command.child.pid);
    await expect(realpath(cwd)).rejects.toMatchObject({code:'ENOENT'});
    expect(()=>process.kill(pid,0)).toThrow();
  }finally{await rm(dir,{force:true,recursive:true});}
},20_000);

it.skipIf(process.platform==='win32')('accepts the SDK maximum of 1024 long scoped registrations without truncation',async()=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'rundo-inventory-max-')));
  try{
    const slug=(i:number)=>'a'.repeat(46)+String(i).padStart(2,'0');
    const names=Array.from({length:32},(_,i)=>slug(i));
    await Promise.all(names.map(id=>writeFile(join(dir,id+'.mjs'),`export default {id:${JSON.stringify(id)},apiVersion:1,
      setup(c){for(const name of ${JSON.stringify(names)})c.registerSandboxProvider(name,{async create(){},async resume(){}});}};`)));
    const rows=JSON.parse((await cli(dir)).stdout).registrations;
    expect(rows).toHaveLength(1024);expect(rows[0].id).toBe(slug(0)+':'+slug(0));
    expect(rows[1023].id).toBe(slug(31)+':'+slug(31));
  }finally{await rm(dir,{force:true,recursive:true});}
});
