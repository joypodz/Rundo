import {lstat,opendir,realpath} from 'node:fs/promises';
import {isAbsolute,join,parse,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {invalidPlugin,isPluginName,registerRundoPlugins,type PluginModule} from './index.ts';

export type PluginEnvironment=Readonly<Record<string,string|undefined>>;
type Identity=Awaited<ReturnType<typeof inspect>>;
async function inspect(path:string,uid:number,directory:boolean){
  if(await realpath(path)!==path)throw invalidPlugin();
  const stat=await lstat(path,{bigint:true});
  if(stat.uid!==BigInt(uid)||(stat.mode&0o022n)!==0n||
    (directory?!stat.isDirectory():!stat.isFile()||stat.nlink!==1n||stat.size<1n||stat.size>131_072n))throw invalidPlugin();
  return stat;
}
const same=(a:Identity,b:Identity)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&
  a.ctimeNs===b.ctimeNs&&a.mtimeNs===b.mtimeNs&&a.size===b.size;

/** Trusted administrator code only. Dynamic import is not a sandbox or signature verification. */
export async function loadRundoPlugins(env:PluginEnvironment=process.env){
  const root=env.RUNDO_PLUGINS_DIR;
  if(root===undefined)return registerRundoPlugins([]);
  const uid=process.getuid?.();
  if(uid===undefined||!root||root.length>4096||!isAbsolute(root)||resolve(root)!==root||
     parse(root).root===root||/[\x00-\x1f\x7f]/.test(root))throw invalidPlugin();
  try{
    const rootIdentity=await inspect(root,uid,true);
    const entries:Array<{id:string;path:string;identity:Identity}>=[];
    let examined=0;
    for await(const entry of await opendir(root)){
      if(++examined>128)throw invalidPlugin();
      if(!entry.name.endsWith('.mjs'))continue;
      const id=entry.name.slice(0,-4);
      if(entries.length>=32||!isPluginName(id)||!entry.isFile())throw invalidPlugin();
      const path=join(root,entry.name);
      entries.push({id,path,identity:await inspect(path,uid,false)});
    }
    const modules:PluginModule[]=[];
    for(const {id,path,identity} of entries.sort((a,b)=>a.id<b.id?-1:a.id===b.id?0:1)){
      if(!same(rootIdentity,await inspect(root,uid,true))||!same(identity,await inspect(path,uid,false)))throw invalidPlugin();
      const entry:unknown=(await import(pathToFileURL(path).href)).default;
      if(!same(identity,await inspect(path,uid,false)))throw invalidPlugin();
      modules.push({id,plugin:entry});
    }
    return await registerRundoPlugins(modules);
  }catch{throw invalidPlugin();}
}
