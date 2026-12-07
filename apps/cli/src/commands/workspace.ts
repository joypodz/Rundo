import {randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {link,lstat,mkdir,mkdtemp,open,realpath,rm,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute,join,parse,relative,resolve,sep} from 'node:path';
import {previewDataDir} from '@rundo/protocol/local-preview';
import {readBoundedWorkspaceText} from './linux-workspace-text.ts';
import {sealedWorkspaceSegment as sealed,systemWorkspacePath,withinWorkspace as inRoot} from './workspace-path-policy.ts';

const usage='用法：workspace add <name> <directory> | workspace check <name> [relative-path] | workspace revoke <name> | workspace read-text <name> <relative-file> | workspace preflight <name> <inspect|read|write|execute> [relative-path]';
const aliasPattern=/^[a-z0-9][a-z0-9-]{0,39}$/;
const idPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Profile={id:string;root:string;fingerprint:string};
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
const catalogFor=(home:string)=>join(home,'.rundo-workspaces');
const revokedFile=(catalog:string,name:string)=>join(catalog,name+'.revoked');
async function isRevoked(catalog:string,name:string){
  try{await lstat(revokedFile(catalog,name));return true;}
  catch(error){
    if(error instanceof Error&&'code' in error&&error.code==='ENOENT')return false;
    throw error;
  }
}
async function checkActive(catalog:string,name:string){
  if(await isRevoked(catalog,name))throw Error('该工作区授权已撤销；如需重新授权，请显式选择新别名。');
}
async function writeProfile(home:string,name:string,profile:Profile){
  await mkdir(home,{recursive:true,mode:0o700});
  await privateDirectory(home);
  const catalog=catalogFor(home);
  await mkdir(catalog,{recursive:true,mode:0o700});
  await privateDirectory(catalog);
  await checkActive(catalog,name);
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
  const catalog=catalogFor(home);
  await privateDirectory(catalog);
  await checkActive(catalog,name);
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
    await checkActive(catalog,name);
    return profile as Profile;
  }finally{await file.close();}
}

export async function prepareWorkspace(name:string,target:string,cwd=process.cwd(),env=process.env){
  if(!aliasPattern.test(name)||!target)throw Error(usage);
  const home=previewDataDir(env),selected=resolve(cwd,target),root=await realpath(selected);
  if(!(await lstat(selected)).isDirectory())throw new Error('请直接选择工作目录，不要选择符号链接');
  if(root===parse(root).root||systemWorkspacePath(root)||inRoot(root,await realpath(homedir()))||root.split(sep).some(sealed)||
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
  if(op==='preflight')return workspacePreflight(args.slice(1),env);
  if(!name||!aliasPattern.test(name)||rest.length)throw new Error(usage);
  const home=previewDataDir(env);
  if(op==='add'&&target)return registerPreparedWorkspace(await prepareWorkspace(name,target,cwd,env));
  if(op==='check')return workspaceMetadata(await readProfile(home,name),home,name,target);
  if(op==='revoke'&&target===undefined)return revokeWorkspace(home,name);
  if(op==='read-text'&&target!==undefined){
    const profile=await readProfile(home,name);
    const validate=async()=>{
      const current=await readProfile(home,name);
      if(current.root!==profile.root||current.id!==profile.id||current.fingerprint!==profile.fingerprint)
        throw Error('工作区授权已变化');
      const scope=await workspaceMetadata(current,home,name,target);
      if(scope.kind!=='file')throw Error('目标不是普通文本文件');
    };
    const result=await readBoundedWorkspaceText(profile.root,target,validate);
    return {name,id:profile.id,...result};
  }
  throw new Error(usage);
}

async function revokeWorkspace(home:string,name:string){
  await privateDirectory(home);
  const catalog=catalogFor(home);
  await privateDirectory(catalog);
  if(await isRevoked(catalog,name))return {name,revoked:true,duplicate:true};
  try{
    await readProfile(home,name);
    // Publish a private, permanent marker without touching the working directory or
    // deleting the original alias record. Alias replacement can never revive an old grant.
    await mkdir(revokedFile(catalog,name),{mode:0o700});
    return {name,revoked:true,duplicate:false};
  }catch(error){
    if(await isRevoked(catalog,name))return {name,revoked:true,duplicate:true};
    throw error;
  }
}

/** Diagnostic only: no permit to open a file, write, or launch a process. */
export async function workspacePreflight(args:string[],env=process.env){
  const [name,action,target,...rest]=args;
  if(!name||!aliasPattern.test(name)||rest.length||!['inspect','read','write','execute'].includes(action)||
    (action==='execute'&&target!==undefined)||(action==='read'&&target===undefined))throw new Error(usage);
  const home=previewDataDir(env);
  const profile=await readProfile(home,name);
  if(action==='execute')return {name,id:profile.id,decision:'blocked',reason:'execution-disabled'};
  const metadata=await workspaceMetadata(profile,home,name,target);
  if(action==='write')return {...metadata,decision:'blocked',reason:'writes-disabled'};
  if(action==='read'&&metadata.kind!=='file')throw Error('工作区读取预检仅支持普通文件');
  return {...metadata,decision:'metadata-only'};
}

async function workspaceMetadata(profile:Profile,home:string,name:string,target?:string){
  const checkRoot=async()=>{
    if(systemWorkspacePath(profile.root)||await realpath(profile.root)!==profile.root||await identity(profile.root)!==profile.fingerprint)
      throw new Error('工作区目录已变更，请重新登记');
  };
  await checkRoot();
  await checkActive(catalogFor(home),name);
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
  if(canonical!==path||systemWorkspacePath(canonical)||!inRoot(profile.root,canonical)||inRoot(stateRoot,canonical))
    throw new Error('相对路径不在工作区允许范围内');
  const info=await lstat(canonical),root=await lstat(profile.root);
  await checkRoot();
  await checkActive(catalogFor(home),name);
  if(info.dev!==root.dev||(!info.isDirectory()&&(!info.isFile()||info.nlink!==1)))
    throw new Error('工作区检查仅支持同一文件系统中的普通目录或单链接文件');
  return {name,id:profile.id,kind:info.isFile()?'file':'directory'};
}
