import {constants} from 'node:fs';
import {lstat,open,opendir} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {AgentManifest,AgentName} from '../agent/manifest.ts';

// Preserve the existing configuration and registration directory for both entry points.
export function agentRegistryDirectory(env:NodeJS.ProcessEnv=process.env){
  return resolve(env.RUNDO_DATA_DIR||'.rundo-local');
}

export const maxBytes=16*1024;
export async function readManifest(file: string,privateOnly=false) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const info=await handle.stat();
    if(!info.isFile()||(privateOnly&&(info.nlink!==1||(info.mode&0o077)!==0||
      (process.getuid!==undefined&&info.uid!==process.getuid()))))throw Error('Agent 清单必须是私有普通文件');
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

export const errorCode=(error:unknown)=>error instanceof Error&&'code' in error?error.code:undefined;
export const publicFields=(manifest:AgentManifest)=>({
  name:manifest.name,driver:manifest.driver,runtime:manifest.runtime,capabilities:manifest.capabilities,
  ...(manifest.authSchema?{authPresentation:{authType:manifest.authSchema.authType,
    fields:manifest.authSchema.fields.map(({kind,required})=>({kind,required}))}}:{}),
});

export async function checkHome(dir:string){
  const stat=await lstat(dir);
  if(!stat.isDirectory()||(stat.mode&0o077)!==0||(process.getuid&&stat.uid!==process.getuid()))
    throw new Error('Agent 清单目录必须是当前用户的私有目录');
}

export async function listRegisteredAgents(home:string){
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
    const manifest=AgentManifest.parse(await readManifest(join(dir,entry.name),true));
    if(manifest.name!==name)throw new Error('Agent 清单名称与文件名不一致');
    agents.push(publicFields(manifest));
  }
  return agents.sort((a,b)=>a.name.localeCompare(b.name));
}
