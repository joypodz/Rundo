import {randomBytes} from 'node:crypto';
import {constants} from 'node:fs';
import {link,lstat,mkdir,mkdtemp,open,realpath,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

const filename='local.token';
const unsafe=(stat:{mode:number;uid:number})=>(stat.mode&0o077)!==0||
  (process.getuid!==undefined&&stat.uid!==process.getuid());
const errorCode=(x:unknown)=>x instanceof Error&&'code' in x?x.code:undefined;

async function checkDirectory(dir:string,canonical:boolean){
  const info=await lstat(dir);
  if(!info.isDirectory()||unsafe(info))throw new Error('本地目录必须由当前用户持有，且不向其他用户开放（例如 0700）');
  if(canonical&&await realpath(dir)!==dir)throw new Error('本地目录必须使用物理路径');
}

export async function readLocalToken(dir:string,canonical=true){
  try{
    await checkDirectory(dir,canonical);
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
    if(errorCode(error)==='ENOENT')throw new Error('尚未初始化本地令牌，请先运行 rundo init');
    if(errorCode(error)==='ELOOP')throw new Error('本地令牌不能是符号链接');
    throw error;
  }
}

export async function initLocalToken(dir:string,canonical=true){
  await mkdir(dir,{recursive:true,mode:0o700});
  await checkDirectory(dir,canonical);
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
    await readLocalToken(dir,canonical);
    return {created};
  }finally{await rm(scratch,{recursive:true,force:true});}
}
