import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { previewDataDir,listRegisteredAgents,readManifest,checkHome,publicFields,errorCode,maxBytes } from '@rundo/protocol/local-preview';
import { AgentManifest, AgentName } from '@rundo/protocol';

const filename = 'rundo-agent.json';
const usage = '用法：agent create <name> | agent validate [file] | agent add <file> | agent list';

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

export async function agentCommand(args: string[], cwd = process.cwd(), env = process.env) {
  const [command, value, ...extra] = args;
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
    await addManifest(previewDataDir(env),manifest);
    return {registered:manifest.name};
  }
  if(command==='list'&&value===undefined)return {agents:await listRegisteredAgents(previewDataDir(env))};
  throw new Error(usage);
}
