import { constants } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, open, opendir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { previewDataDir } from '@rundo/protocol/local-preview';
import { AgentManifest, AgentName } from '@rundo/protocol';

const filename = 'rundo-agent.json';
const maxBytes = 16 * 1024;
const usage = '用法：agent create <name> | agent validate [file] | agent add <file> | agent list';

async function readManifest(file: string) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    if (!(await handle.stat()).isFile()) throw new Error('清单必须是普通文件');
    const buffer = Buffer.alloc(maxBytes + 1);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await handle.read(buffer, used, buffer.length - used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used > maxBytes) throw new Error('清单不能超过 16 KiB');
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, used))) as unknown;
    } catch {
      throw new Error('清单必须是有效的 UTF-8 JSON');
    }
  } finally {
    await handle.close();
  }
}

const errorCode=(error:unknown)=>error instanceof Error&&'code' in error?error.code:undefined;
const publicFields=(manifest:AgentManifest)=>({
  name:manifest.name,driver:manifest.driver,runtime:manifest.runtime,capabilities:manifest.capabilities,
});

async function checkHome(dir:string){
  const stat=await lstat(dir);
  if(!stat.isDirectory()||(stat.mode&0o077)!==0||(process.getuid&&stat.uid!==process.getuid()))
    throw new Error('Agent 清单目录必须是当前用户的私有目录');
}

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

async function listManifests(home:string){
  const dir=join(home,'agents');
  try{await checkHome(home);await checkHome(dir);}
  catch(error){if(errorCode(error)==='ENOENT')return [];throw error;}
  const agents:Array<ReturnType<typeof publicFields>>=[];
  let examined=0;
  for await (const entry of await opendir(dir)){
    if(++examined>256)throw new Error('Agent 清单目录项过多');
    if(!entry.name.endsWith('.json'))continue;
    const name=entry.name.slice(0,-5);
    if(!entry.isFile()||!AgentName.safeParse(name).success)throw new Error('Agent 清单文件名或类型无效');
    const manifest=AgentManifest.parse(await readManifest(join(dir,entry.name)));
    if(manifest.name!==name)throw new Error('Agent 清单名称与文件名不一致');
    agents.push(publicFields(manifest));
  }
  return agents.sort((a,b)=>a.name.localeCompare(b.name));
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
  if(command==='list'&&value===undefined)return {agents:await listManifests(previewDataDir(env))};
  throw new Error(usage);
}
