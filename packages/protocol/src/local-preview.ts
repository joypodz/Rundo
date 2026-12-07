import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const filename='local.token';
const unsafe=(stat:{mode:number;uid:number})=>(stat.mode&0o077)!==0||
  (process.getuid!==undefined&&stat.uid!==process.getuid());
const errorCode=(x:unknown)=>x instanceof Error&&'code' in x?x.code:undefined;

export function previewDataDir(env:NodeJS.ProcessEnv=process.env){
  return resolve(env.RUNDO_DATA_DIR||'.rundo-local');
}

async function checkDirectory(dir:string){
  const info=await lstat(dir);
  if(!info.isDirectory()||unsafe(info))throw new Error('本地预览目录必须由当前用户持有，且不向其他用户开放（例如 0700）');
}

export async function previewToken(env:NodeJS.ProcessEnv=process.env){
  if(env.RUNDO_PREVIEW_TOKEN!==undefined){
    if(env.RUNDO_PREVIEW_TOKEN.length<32||!(/^[\x21-\x7e]+$/).test(env.RUNDO_PREVIEW_TOKEN))
      throw new Error('RUNDO_PREVIEW_TOKEN 必须是至少 32 字符的可见 ASCII 字符串');
    return env.RUNDO_PREVIEW_TOKEN;
  }
  try{
    const dir=previewDataDir(env);
    await checkDirectory(dir);
    const file=await open(join(dir,filename),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const info=await file.stat();
      if(!info.isFile()||unsafe(info)||info.size!==65)throw new Error('本地令牌不是私有的有效文件');
      const bytes=Buffer.alloc(66);
      let used=0;
      for(;;){
        if(used===bytes.length)break;
        const {bytesRead}=await file.read(bytes,used,bytes.length-used);
        if(!bytesRead)break;
        used+=bytesRead;
      }
      const value=bytes.subarray(0,used).toString('utf8');
      if(!/^[a-f0-9]{64}\n$/.test(value))throw new Error('本地令牌内容无效');
      return value.slice(0,-1);
    }finally{await file.close();}
  }catch(error){
    if(errorCode(error)==='ENOENT')throw new Error('尚未初始化本地令牌，请运行 pnpm rundo init');
    if(errorCode(error)==='ELOOP')throw new Error('本地令牌不能是符号链接');
    throw error;
  }
}

export async function initLocalPreview(env:NodeJS.ProcessEnv=process.env){
  if(env.RUNDO_PREVIEW_TOKEN!==undefined)throw new Error('当前使用环境变量令牌；请先清除该变量，再初始化本地令牌');
  const dir=previewDataDir(env);
  await mkdir(dir,{recursive:true,mode:0o700});
  await checkDirectory(dir);
  const scratch=await mkdtemp(join(dir,'.token-'));
  let created=false;
  try{
    const source=join(scratch,filename);
    await writeFile(source,randomBytes(32).toString('hex')+'\n',{flag:'wx',mode:0o600});
    try{
      // Publish a complete file atomically without replacing another initializer's token.
      await link(source,join(dir,filename));
      created=true;
    }catch(error){
      if(errorCode(error)!=='EEXIST')throw error;
    }
    await previewToken(env);
    return {created};
  }finally{await rm(scratch,{recursive:true,force:true});}
}

/** Bound PEM reads and reject leaf links and nonregular files before reading. */
export async function readMockTlsPem(path:string,privateKey=false){
  try{
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const info=await file.stat();
      const max=64*1024;
      if(!info.isFile()||info.size<1||info.size>max||(privateKey&&(unsafe(info)||info.nlink!==1)))throw Error();
      const bytes=Buffer.alloc(max+1);
      let used=0;
      while(used<bytes.length){
        const {bytesRead}=await file.read(bytes,used,bytes.length-used);
        if(!bytesRead)break;
        used+=bytesRead;
      }
      if(used!==info.size)throw Error();
      return bytes.subarray(0,used);
    }finally{await file.close();}
  }catch{throw Error(privateKey?'Mock TLS 私钥必须是当前用户持有的私有普通文件。':'无法读取有效的本机 Mock TLS PEM 文件。');}
}

export function mockDeviceTlsPort(raw:string|undefined,httpPort:number){
  if(!raw||!(/^[1-9][0-9]{0,4}$/).test(raw)||Number(raw)>65535||Number(raw)===httpPort)
    throw Error('RUNDO_MOCK_DEVICE_TLS_PORT 必须是与预览 HTTP 不同的有效端口。');
  return Number(raw);
}

export { listRegisteredAgents, readManifest, checkHome, publicFields, errorCode, maxBytes } from './local-agent-registry.ts';
