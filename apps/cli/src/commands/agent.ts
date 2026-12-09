import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { agentRegistryDirectory,listRegisteredAgents,readManifest,checkHome,publicFields,errorCode,maxBytes } from '@rundo/protocol/local-agent-registry';
import { AgentManifest, AgentName } from '@rundo/protocol/agent';
import {builtinAgent} from '@rundo/protocol/agent-catalog';

import {nativeAuthStatus} from './agent-auth-status.ts';
import {builtInPlan,builtinCatalog} from './agent-plan.ts';

const filename = 'rundo-agent.json';
const usage = '用法：agent create <name> | agent validate [file] | agent add <file> | agent add --builtin <name> [--install <manager>] | agent list | agent catalog | agent plan <name> | agent auth <name> | agent install <name> <npm|pnpm|brew>';

async function addManifest(home:string,manifest:AgentManifest){
  await mkdir(home,{recursive:true,mode:0o700});
  await checkHome(home);
  const dir=join(home,'agents');
  await mkdir(dir,{mode:0o700}).catch(error=>{if(errorCode(error)!=='EEXIST')throw error;});
  await checkHome(dir);
  const scratch=await mkdtemp(join(dir,'.register-'));
  try{
    const source=join(scratch,'manifest');
    const data=JSON.stringify(manifest)+'\n';
    if(Buffer.byteLength(data)>maxBytes)throw new Error('标准化后的清单不能超过 16 KiB');
    await writeFile(source,data,{flag:'wx',mode:0o600});
    // Commit only validated, complete manifests; never replace a previous registration.
    await link(source,join(dir,manifest.name+'.json'));
  }finally{await rm(scratch,{recursive:true,force:true});}
}

const installConfirmed:typeof import('./agent-install.ts').interactiveInstall=async(...args)=>
  (await import('./agent-install.ts')).interactiveInstall(...args);

export async function agentCommand(args:string[],cwd=process.cwd(),env=process.env,install=installConfirmed) {
  const [command, value, ...extra] = args;
  if(command==='add'&&value==='--builtin'&&(extra.length===1||extra.length===3&&extra[1]==='--install')){
    const [name,,manager]=extra;
    if(name===undefined)throw Error('未知内置 Agent');
    const candidate=builtinAgent(name);
    if(!candidate)throw Error('未知内置 Agent');
    let plan=await builtInPlan(name,env);
    if(manager!==undefined&&!plan.options.some(option=>option.packageManager===manager))throw Error('这个 Agent 没有对应的安装配方');
    if(!plan.available&&manager){
      const outcome=await install(name,manager,env);
      // An installer exit status is not proof that the expected executable is now on PATH.
      plan=await builtInPlan(name,env);
      if(outcome.status==='declined'||!plan.available)return {registered:false,plan,installation:outcome};
    }
    if(!plan.available)return {registered:false,plan};
    await addManifest(agentRegistryDirectory(env),candidate.manifest);
    const native=await nativeAuthStatus(candidate.manifest.name,env);
    return {registered:candidate.manifest.name,authStatus:plan.authStatus,
      ...(native==='not-found'||native==='not-supported'?{}:{nativeAuthStatus:native})};
  }
  const [manager]=extra;
  if(command==='install'&&value&&extra.length===1&&manager!==undefined){
    return install(value,manager,env);
  }
  if (extra.length > 0) throw new Error(usage);
  if (command === 'create') {
    const name = AgentName.parse(value);
    const manifest = AgentManifest.parse({
      name, displayName: name, version: '0.1.0', driver: 'acp', runtime: 'local',
      entry: 'your-agent --acp', capabilities: { tags: [], supportsSteer: false, costTier: 'low' },
    });
    // Exclusive creation protects the user's existing manifest, including when commands race.
    await writeFile(resolve(cwd, filename), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return { created: filename, name };
  }
  if (command === 'validate') {
    const manifest = AgentManifest.parse(await readManifest(resolve(cwd, value ?? filename)));
    // Do not echo commands, endpoints, or environment variables in CLI output.
    return publicFields(manifest);
  }
  if(command==='add'&&value){
    const manifest=AgentManifest.parse(await readManifest(resolve(cwd,value)));
    await addManifest(agentRegistryDirectory(env),manifest);
    return {registered:manifest.name};
  }
  if(command==='catalog'&&value===undefined)return {agents:builtinCatalog()};
  if(command==='plan'&&value)return builtInPlan(value,env);
  if(command==='auth'&&value){
    if(!builtinAgent(value))throw Error('未知内置 Agent');
    return {name:value,nativeAuthStatus:await nativeAuthStatus(value,env),acpAuthStatus:'not-checked'};
  }
  if(command==='list'&&value===undefined)return {agents:await listRegisteredAgents(agentRegistryDirectory(env))};
  throw new Error(usage);
}
