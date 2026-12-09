import {constants} from 'node:fs';
import {access,lstat,open,opendir,realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute,join,normalize,parse,relative,sep} from 'node:path';
import {protectedWorkspaceSegment} from '../workspace/protected.ts';
export {protectedWorkspaceSegment as sealedWorkspaceSegment};

export function withinWorkspace(root:string,path:string){
  const rel=relative(root,path);
  return rel===''||(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep));
}

/** Scope restrictions for canonical Unix paths; no path is opened by this check. */
export function systemWorkspacePath(path:string){
  if(sep!=='/')return false;
  const canonical=path.toLowerCase();
  return ['/etc','/private/etc','/proc','/sys','/dev','/run','/usr','/bin','/sbin','/system','/private/var/db','/var/db']
    .some(root=>withinWorkspace(root,canonical));
}
export const aliasPattern=/^[a-z0-9][a-z0-9-]{0,39}$/;
const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export type Profile={id:string;root:string;fingerprint:string};
export async function privateDirectory(dir:string){
  const info=await lstat(dir);
  if(!info.isDirectory()||(info.mode&0o077)!==0||(process.getuid&&info.uid!==process.getuid()))
    throw new Error('工作区配置目录必须由当前用户独占');
}
const fingerprint=(info:{dev:bigint;ino:bigint;birthtimeNs:bigint})=>[info.dev,info.ino,info.birthtimeNs].join(':');
export async function identity(path:string){
  const st=await lstat(path,{bigint:true});
  if(!st.isDirectory())throw new Error('工作区必须是普通目录');
  return fingerprint(st);
}
export const catalogFor=(home:string)=>join(home,'.rundo-workspaces');
export const revokedFile=(catalog:string,name:string)=>join(catalog,name+'.revoked');
export async function isRevoked(catalog:string,name:string){
  try{await lstat(revokedFile(catalog,name));return true;}
  catch(error){
    if(error instanceof Error&&'code' in error&&error.code==='ENOENT')return false;
    throw error;
  }
}
export async function checkActive(catalog:string,name:string){
  if(await isRevoked(catalog,name))throw Error('该工作区授权已撤销；如需重新授权，请显式选择新别名。');
}
export async function readProfile(home:string,name:string,singleLink=false){
  if(!aliasPattern.test(name))throw Error('工作区别名无效');
  await privateDirectory(home);
  const catalog=catalogFor(home);
  await privateDirectory(catalog);
  await checkActive(catalog,name);
  const file=await open(join(catalog,name+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=await file.stat();
    if(!stat.isFile()||(singleLink&&stat.nlink!==1)||stat.size>4096||(stat.mode&0o077)!==0||(process.getuid&&stat.uid!==process.getuid()))
      throw new Error('工作区授权文件不安全');
    let size=0;const data=Buffer.alloc(4097);
    while(size<data.length){
      const {bytesRead}=await file.read(data,size,data.length-size);
      if(!bytesRead)break;
      size+=bytesRead;
    }
    if(size>4096)throw new Error('工作区授权文件过大');
    const profile=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data.subarray(0,size))) as Partial<Profile>;
    if(typeof profile?.id!=='string'||!idPattern.test(profile.id)||typeof profile.root!=='string'||
      !isAbsolute(profile.root)||typeof profile.fingerprint!=='string')throw new Error('工作区授权文件无效');
    await checkActive(catalog,name);
    return profile as Profile;
  }finally{await file.close();}
}


export type WorkspaceAlias={alias:string;state:'available'|'unavailable'};
export async function listLocalWorkspaceAliases(home:string):Promise<WorkspaceAlias[]>{
  const catalog=catalogFor(home);
  try{
    await privateDirectory(home);
    await privateDirectory(catalog);
  }catch(error){
    if(error instanceof Error&&'code' in error&&error.code==='ENOENT')return [];
    throw Error('无法读取私有工作区目录');
  }
  if(await realpath(catalog)!==catalog)throw Error('无法读取私有工作区目录');
  const names:string[]=[];
  let scanned=0;
  for await(const entry of await opendir(catalog)){
    if(++scanned>256)throw Error('工作区目录超过预览上限');
    if(entry.isFile()&&entry.name.endsWith('.json')&&aliasPattern.test(entry.name.slice(0,-5)))names.push(entry.name.slice(0,-5));
  }
  if(names.length>32)throw Error('工作区目录超过预览上限');
  const rows:WorkspaceAlias[]=[],privateHome=await realpath(homedir());
  for(const alias of names.sort()){
    if(await isRevoked(catalog,alias))continue;
    let state:WorkspaceAlias['state']='unavailable';
    try{
      const profile=await readProfile(home,alias,true),root=profile.root;
      if(normalize(root)!==root||root===parse(root).root||systemWorkspacePath(root)||
        root.split(sep).some(protectedWorkspaceSegment)||withinWorkspace(root,privateHome)||withinWorkspace(home,root))
        throw Error('不支持的工作区位置');
      const info=await lstat(root,{bigint:true});
      if(!info.isDirectory()||(info.mode&0o444n)===0n||(info.mode&0o111n)===0n||
        await realpath(root)!==root||fingerprint(info)!==profile.fingerprint)throw Error('工作区已变化');
      await access(root,constants.R_OK|constants.X_OK);
      if(await identity(root)!==profile.fingerprint)throw Error('工作区已变化');
      state='available';
    }catch{/* Keep filesystem details private. This list is not an execution grant. */}
    if(!await isRevoked(catalog,alias))rows.push({alias,state});
  }
  // A changed catalog is never served, even if individual entries could be read.
  await privateDirectory(home);await privateDirectory(catalog);
  if(await realpath(catalog)!==catalog)throw Error('无法读取私有工作区目录');
  return rows;
}
