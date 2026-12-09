import {mkdtemp,chmod,realpath,rm,lstat,readFile,symlink,writeFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {describe,expect,it} from 'vitest';
import {loadLocalRuntimeConfig,mergeRuntimeConfig} from '../../packages/protocol/src/config/file.ts';
import {configCommand} from '../../apps/cli/src/commands/config.ts';

const database='postgresql://fixture:synthetic-secret@127.0.0.1/app';
const redis='redis://127.0.0.1:6379';
async function temporary<T>(test:(env:NodeJS.ProcessEnv,directory:string)=>Promise<T>){
  const directory=await realpath(await mkdtemp(join(tmpdir(),'rundo-config-')));
  try{return await test({RUNDO_HOME:directory},directory);}finally{await rm(directory,{recursive:true,force:true});}
}

describe.skipIf(process.getuid===undefined)('owner-private runtime config',()=>{
  it('uses env over file, redacts credentials and resets file without deleting other files',async()=>temporary(async(env,directory)=>{
    expect(await configCommand(['get','RUNDO_PORT'],env)).toMatchObject({source:'default',value:null});
    await configCommand(['set','RUNDO_PORT','4321'],env);
    await configCommand(['set','RUNDO_DB_URL','--stdin'],env,async()=>database+'\n');
    expect(await configCommand(['get','RUNDO_PORT'],env)).toMatchObject({source:'file',value:'4321'});
    expect(await configCommand(['get','RUNDO_PORT'],{...env,RUNDO_PORT:'6543'})).toMatchObject({source:'env',value:'6543'});
    expect(await configCommand(['get','RUNDO_DB_URL'],env)).toMatchObject({source:'file',value:'***'});
    expect(JSON.stringify(await configCommand(['list'],env))).not.toContain('synthetic-secret');
    const file=join(directory,'config.json');
    expect((await lstat(file)).mode&0o777).toBe(0o600);
    expect((await loadLocalRuntimeConfig(env)).env.RUNDO_DB_URL).toBe(database);
    await writeFile(join(directory,'local.token'),'untouched',{mode:0o600});
    await configCommand(['reset'],env);
    expect(await readFile(join(directory,'local.token'),'utf8')).toBe('untouched');
    expect((await loadLocalRuntimeConfig(env)).file).toEqual({});
  }));

  it('rejects bad and unknown values before replacing a valid file',async()=>temporary(async(env)=>{
    await configCommand(['set','RUNDO_PORT','4020'],env);
    await expect(configCommand(['set','RUNDO_PORT','65536'],env)).rejects.toThrow();
    await expect(configCommand(['import','--stdin'],env,async()=>'{"RUNDO_HOME":"/tmp/other"}')).rejects.toThrow();
    await expect(configCommand(['import','--stdin'],env,async()=>'broken-json')).rejects.toThrow();
    await expect(configCommand(['set','RUNDO_DB_URL',database],env)).rejects.toThrow(/--stdin/);
    expect((await loadLocalRuntimeConfig(env)).file).toEqual({RUNDO_PORT:'4020'});
  }));

  it('requires a real private file for reads/import and refuses an occupied write lock',async()=>temporary(async(env,directory)=>{
    const other=join(directory,'other.json'),target=join(directory,'config.json');
    await writeFile(other,'{"RUNDO_PORT":"4371"}',{mode:0o600});
    await symlink(other,target);
    await expect(loadLocalRuntimeConfig(env)).rejects.toThrow(/不可安全访问/);
    await expect(configCommand(['import',target],env)).rejects.toThrow();
    await rm(target);
    await chmod(other,0o644);
    await expect(configCommand(['import',other],env)).rejects.toThrow();
    await chmod(other,0o600);
    await configCommand(['import',other],env);
    await mkdir(join(directory,'.config-write'),{mode:0o700});
    await expect(configCommand(['set','RUNDO_PORT','5300'],env)).rejects.toThrow(/正在写入/);
    expect((await loadLocalRuntimeConfig(env)).file.RUNDO_PORT).toBe('4371');
    expect(await readFile(other,'utf8')).toBe('{"RUNDO_PORT":"4371"}');
  }));
});

it('lets a legacy environment Redis value override a file value, but rejects conflicting env aliases',()=>{
  expect(mergeRuntimeConfig({RUNDO_REDIS_URL:redis},{REDIS_URL:'rediss://fixture.example'})).toEqual({REDIS_URL:'rediss://fixture.example'});
  expect(()=>mergeRuntimeConfig({},{RUNDO_REDIS_URL:redis,REDIS_URL:'rediss://fixture.example'})).toThrow(/冲突/);
});
