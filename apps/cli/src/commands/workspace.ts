import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {link,lstat,mkdir,mkdtemp,open,realpath,rm,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute,join,parse,relative,resolve,sep} from 'node:path';
import {previewDataDir} from '@rundo/protocol/local-preview';

const usage='用法：workspace add <name> <directory> | workspace check <name> [relative-path]';
const aliasPattern=/^[a-z0-9][a-z0-9-]{0,39}$/;
const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sealedSegments=new Set(['.git','.ssh','.aws','.gnupg','.config','.kube','.codex','.agents']);
type Profile={id:string;root:string;fingerprint:string};
const sealed=(name:string)=>{
  const lower=name.toLowerCase();
  return sealedSegments.has(lower)||lower==='.env'||lower.startsWith('.env.')||lower.startsWith('.rundo');
};
function inRoot(root:string,path:string){
  const rel=relative(root,path);
  return rel===''||(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep));
}
async function privateDirectory(dir:string){
  const info=await lstat(dir);
  if(!info.isDirectory()||(info.mode&0o077)!==0||(process.getuid&&info.uid!==process.getuid()))
    throw new Error('工作区配置目录必须由当前用户独占');
}
const fingerprint=(info:{dev:bigint;ino:bigint;birthtimeNs:bigint})=>[info.dev,info.ino,info.birthtimeNs].join(':');
async function identity(path:string){
  const st=await lstat(path,{bigint:true});
  if(!st.isDirectory())throw new Error('工作区必须是普通目录');
  return fingerprint(st);
}
async function writeProfile(home:string,name:string,profile:Profile){
  await mkdir(home,{recursive:true,mode:0o700});
  await privateDirectory(home);
  const catalog=join(home,'.rundo-workspaces');
  await mkdir(catalog,{recursive:true,mode:0o700});
  await privateDirectory(catalog);
  const tmp=await mkdtemp(join(catalog,'.workspace-'));
  try{
    const file=join(tmp,'profile');
    const data=JSON.stringify(profile);
    if(Buffer.byteLength(data)>4096)throw new Error('工作区路径过长');
    await writeFile(file,data,{flag:'wx',mode:0o600});
    // A caller may choose a new alias, but never silently move an existing grant.
    await link(file,join(catalog,name+'.json'));
  }finally{await rm(tmp,{recursive:true,force:true});}
}
async function readProfile(home:string,name:string){
  await privateDirectory(home);
  const catalog=join(home,'.rundo-workspaces');
  await privateDirectory(catalog);
  const file=await open(join(catalog,name+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=await file.stat();
    if(!stat.isFile()||(stat.mode&0o077)!==0||(process.getuid&&stat.uid!==process.getuid()))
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
    return profile as Profile;
  }finally{await file.close();}
}

export async function prepareWorkspace(name:string,target:string,cwd=process.cwd(),env=process.env){
  if(!aliasPattern.test(name)||!target)throw Error(usage);
  const home=previewDataDir(env),selected=resolve(cwd,target),root=await realpath(selected);
  if(!(await lstat(selected)).isDirectory())throw new Error('请直接选择工作目录，不要选择符号链接');
  if(root===parse(root).root||inRoot(root,await realpath(homedir()))||root.split(sep).some(sealed)||
    inRoot(home,root))throw new Error('不能将系统目录、私有配置或 Rundo 数据目录作为工作区');
  return {name,home,root,fingerprint:await identity(root)};
}
export async function registerPreparedWorkspace(plan:Awaited<ReturnType<typeof prepareWorkspace>>,reuse=false){
  const {name,home,root,fingerprint}=plan;
  if(await realpath(root)!==root||await identity(root)!==fingerprint)throw Error('工作区目录已变更，请重新登记');
  const id=randomUUID();
  try{
    await writeProfile(home,name,{id,root,fingerprint});
    return {name,id};
  }catch(error){
    if(!reuse||!(error instanceof Error)||!('code' in error)||error.code!=='EEXIST')throw error;
    // Init may reopen an exact grant, never retarget the same alias or file identity.
    const prior=await readProfile(home,name);
    if(prior.root!==root||prior.fingerprint!==fingerprint)throw Error('该工作区别名已绑定其他目录或目录身份');
    return {name,id:prior.id};
  }
}

export async function workspaceCommand(args:string[],cwd=process.cwd(),env=process.env){
  const [op,name,target,...rest]=args;
  if(!name||!aliasPattern.test(name)||rest.length)throw new Error(usage);
  const home=previewDataDir(env);
  if(op==='add'&&target)return registerPreparedWorkspace(await prepareWorkspace(name,target,cwd,env));
  if(op==='check'){
    const profile=await readProfile(home,name);
    if(await realpath(profile.root)!==profile.root||await identity(profile.root)!==profile.fingerprint)
      throw new Error('工作区目录已变更，请重新登记');
    if(target===undefined)return {name,id:profile.id,kind:'directory'};
    const parts=target.split('/');
    if(target.length>1000||parts.some(part=>!part||part==='.'||part==='..'||sealed(part)||/[\\:\x00-\x1f]/.test(part)))
      throw new Error('相对路径不在允许范围内');
    let path=profile.root;
    for(const part of parts){
      path=join(path,part);
      if((await lstat(path)).isSymbolicLink())throw new Error('工作区检查不跟随符号链接');
    }
    const canonical=await realpath(path),stateRoot=await realpath(home);
    if(!inRoot(profile.root,canonical)||inRoot(stateRoot,canonical))throw new Error('相对路径不在工作区允许范围内');
    const info=await lstat(path);
    if(!info.isFile()&&!info.isDirectory())throw new Error('工作区检查仅支持普通文件或目录');
    return {name,id:profile.id,kind:info.isFile()?'file':'directory'};
  }
  throw new Error(usage);
}
