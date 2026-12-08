import {lstat,realpath} from 'node:fs/promises';
import {isAbsolute,relative,sep} from 'node:path';

export type WorkspaceGrant=Readonly<{owner:string;workspace:string;root:string}>;
export type GuardedRead=Readonly<{owner:string;workspace:string;path:string}>;
type FileIdentity=Readonly<{dev:bigint;ino:bigint}>;
const denied=()=>Error('操作不在授权工作区内');
const control=/[\x00-\x1f\x7f]/;
const token=(value:string)=>typeof value==='string'&&value.length>0&&value.length<=128&&!control.test(value);
const ownedPath=(root:string,path:string)=>{
  const within=relative(root,path);
  return within!==''&&within!=='..'&&!within.startsWith('..'+sep)&&!isAbsolute(within);
};
const same=(a:FileIdentity,b:FileIdentity)=>a.dev===b.dev&&a.ino===b.ino;

async function exactIdentity(path:string,kind:'directory'|'file'){
  if(!isAbsolute(path)||control.test(path)||await realpath(path)!==path)throw denied();
  const identity=await lstat(path,{bigint:true});
  if(kind==='directory'?!identity.isDirectory():!identity.isFile()||identity.nlink!==1n)throw denied();
  return Object.freeze({dev:identity.dev,ino:identity.ino});
}

/** Authorizes review of a physically scoped read request; it never opens a file or executes a tool. */
export async function workspaceSafetyFuse(grant:WorkspaceGrant,active:()=>boolean){
  const {owner,workspace,root}=grant;
  if(!token(owner)||!token(workspace)||!active())throw denied();
  // Pin the directory identity, not just its name: the same path can point to a replacement later.
  const rootIdentity=await exactIdentity(root,'directory').catch(()=>{throw denied();});
  const assertRoot=async()=>{
    try{if(!active()||!same(await exactIdentity(root,'directory'),rootIdentity)||!active())throw denied();}
    catch{throw denied();}
  };
  return Object.freeze({
    assertRoot,
    async inspectRead(input:GuardedRead){
      const {owner:actor,workspace:requested,path}=input;
      if(!active()||actor!==owner||requested!==workspace||!isAbsolute(path)||!ownedPath(root,path))throw denied();
      try{
        await assertRoot();
        const file=await exactIdentity(path,'file');
        if(!active())throw denied();
        // This is only a review ticket. A later consumer must recheck after opening a path-safe fd.
        return Object.freeze({root,path,rootIdentity,file});
      }catch{throw denied();}
    },
  });
}
