import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {chmod,lstat,mkdir,mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {expect,it} from 'vitest';
import {initLocalToken} from '../../packages/protocol/src/local/token.ts';

const exec=promisify(execFile),entry=fileURLToPath(new URL('../../apps/cli/src/production-cli.ts',import.meta.url));
// Multiple CLI processes run in each scenario; each individual launch still has its own 5 s limit.
const diagnosticScenarioMs=15_000;
const secret='details-not-for-terminal-'+randomUUID();
type Code='CONFIG_MISSING'|'CONFIG_ACCESS'|'CONFIG_JSON'|'WORKSPACE_PATH'|'AGENT_PATH'|'AGENT_SEARCH'|
  'TOKEN_MISSING'|'TOKEN_INVALID'|'DATABASE_CONFIG'|'DATABASE_OPEN'|'REDIS_LOCAL'|'PORT_IN_USE'|'ENVIRONMENT';

async function inTemp(use:(root:string)=>Promise<void>){
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-local-diagnostics-')));
  try{await use(root);}finally{await rm(root,{recursive:true,force:true});}
}
function run(root:string,home:string,args:string[],overrides:NodeJS.ProcessEnv={}){
  return exec(process.execPath,[entry,...args],{cwd:root,env:{HOME:root,RUNDO_HOME:home,PATH:'',LANG:'C.UTF-8',...overrides},timeout:5000});
}
async function expectFailure(result:ReturnType<typeof run>,code:Code){
  await expect(result).rejects.toMatchObject({code:1,stderr:expect.stringContaining('['+code+']')});
  const failure=await result.catch(error=>error as {stderr:string;stdout:string});
  expect(failure.stderr).not.toContain(secret);
  expect(failure.stderr).not.toContain(tmpdir()+'/rundo-local-diagnostics-');
  expect(failure.stdout).toBe('');
}
async function fixture(root:string){
  const home=join(root,'state'),workspace=join(root,'workspace');
  const executable=join(root,'private-agent.mjs'),marker=join(root,'started');
  await initLocalToken(home);await mkdir(workspace);
  await writeFile(executable,'#!/usr/bin/env node\nimport {writeFileSync} from "node:fs";\nwriteFileSync('+JSON.stringify(marker)+',"incorrect");',
    {flag:'wx',mode:0o700});
  const config={directory:home,owner:'fixture',tenant:'test',port:0,agent:{workspace:'test',root:workspace,executable,args:[secret]}};
  const path=join(home,'server.json'),save=(value:unknown)=>writeFile(path,JSON.stringify(value),{mode:0o600});
  await save(config);
  return {home,workspace,executable,path,save,config,marker};
}

it.skipIf(process.platform==='win32')('distinguishes a missing config, insecure file and malformed JSON without echoing data',()=>inTemp(async root=>{
  const home=join(root,'not-initialized');
  await expectFailure(run(root,home,['up','--web']),'CONFIG_MISSING');
  await expect(lstat(home)).rejects.toMatchObject({code:'ENOENT'});
  const setup=await fixture(root);
  await chmod(setup.path,0o644);
  await expectFailure(run(root,setup.home,['up','--web']),'CONFIG_ACCESS');
  await chmod(setup.path,0o600);
  await writeFile(setup.path,'{ malformed '+secret);
  await expectFailure(run(root,setup.home,['doctor','--local']),'CONFIG_JSON');
}),diagnosticScenarioMs);

it.skipIf(process.platform==='win32')('gives specific registration or token errors through both the CLI and the shared checks',()=>inTemp(async root=>{
  const {home,workspace,executable,save,config}=await fixture(root);
  const doctor=()=>run(root,home,['doctor','--local']);
  const link=join(root,'alias');await symlink(workspace,link);
  await save({...config,agent:{...config.agent,root:link}});await expectFailure(doctor(),'WORKSPACE_PATH');
  await save({...config,agent:{...config.agent,executable:join(root,'missing')}});await expectFailure(doctor(),'AGENT_PATH');
  await save({...config,agent:{...config.agent,searchPath:[join(root,'missing')]}});await expectFailure(doctor(),'AGENT_SEARCH');
  await save(config);
  await chmod(executable,0o600);await expectFailure(doctor(),'AGENT_PATH');await chmod(executable,0o700);
  await chmod(join(home,'local.token'),0o644);await expectFailure(doctor(),'TOKEN_INVALID');
  await rm(join(home,'local.token'));await expectFailure(run(root,home,['up','--web']),'TOKEN_MISSING');
}),diagnosticScenarioMs);

it.skipIf(process.platform==='win32')('the doctor does not launch, rewrite config or open a database',()=>inTemp(async root=>{
  const {home,path,marker}=await fixture(root);
  const database=join(home,'runtime.sqlite');
  const configBefore=await readFile(path),tokenBefore=await readFile(join(home,'local.token'));
  expect((await run(root,home,['doctor','--local'])).stdout).toMatch(/本机自检通过.*未启动 Agent/);
  expect(await readFile(path)).toEqual(configBefore);
  expect(await readFile(join(home,'local.token'))).toEqual(tokenBefore);
  await expect(lstat(database)).rejects.toMatchObject({code:'ENOENT'});
  await expect(lstat(marker)).rejects.toMatchObject({code:'ENOENT'});
  const other=join(root,'external');await writeFile(other,'leave alone');await symlink(other,database);
  await expectFailure(run(root,home,['doctor','--local']),'DATABASE_OPEN');
  expect(await readFile(other,'utf8')).toBe('leave alone');
}),diagnosticScenarioMs);

it.skipIf(process.platform==='win32')('names a nonlocal backend or occupied port without printing credentials',()=>inTemp(async root=>{
  const {home}=await fixture(root);
  await expectFailure(run(root,home,['up','--web'],{RUNDO_REDIS_URL:'redis://:'+secret+'@127.0.0.1:6379/0'}),'REDIS_LOCAL');
  await expectFailure(run(root,home,['doctor','--local'],{RUNDO_DB_URL:'postgresql://user:'+secret+'@db.invalid/rundo?sslmode=verify-full'}),'DATABASE_CONFIG');
  await expectFailure(run(root,home,['doctor','--local'],{RUNDO_DAEMON_DIR:join(root,'conflicting')}),'ENVIRONMENT');
  const server=createServer(),ready=once(server,'listening');
  server.listen(0,'127.0.0.1');await ready;
  try{
    const addr=server.address();if(!addr||typeof addr==='string')throw Error('missing test address');
    await expectFailure(run(root,home,['up','--web'],{RUNDO_PORT:String(addr.port)}),'PORT_IN_USE');
  }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
}),diagnosticScenarioMs);
