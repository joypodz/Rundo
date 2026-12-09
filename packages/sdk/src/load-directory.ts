import {createHash} from 'node:crypto';
import {lstat,opendir,readFile,realpath} from 'node:fs/promises';
import {dirname,isAbsolute,join,parse,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseRuntimeEnvironment} from '@rundo/protocol/runtime-environment';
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
async function verifyAncestorOwnership(root:string,uid:number){
  let path=dirname(root);
  for(;;){
    const stat=await lstat(path);
    // An untrusted writer in a parent may rename a perfectly private plugin directory.
    // Root-owned sticky system temp directories are safe for a uid-owned child.
    if(!stat.isDirectory()||(stat.uid!==0&&stat.uid!==uid)||
      (stat.mode&0o022)!==0&&(stat.mode&0o1000)===0)throw invalidPlugin();
    const parent=dirname(path);
    if(parent===path)return;
    path=parent;
  }
}
const same=(a:Identity,b:Identity)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&
  a.ctimeNs===b.ctimeNs&&a.mtimeNs===b.mtimeNs&&a.size===b.size;

/** Trusted administrator code only. Dynamic import is not a sandbox or signature verification. */
export type PluginEntryPin=Readonly<{pluginId:string;sha256:string}>;
export async function loadRundoPlugins(env:PluginEnvironment=process.env,pin?:PluginEntryPin){
  let root:string|undefined;
  try{root=parseRuntimeEnvironment({RUNDO_PLUGINS_DIR:env.RUNDO_PLUGINS_DIR}).pluginsDir;}
  catch{throw invalidPlugin();}
  if(pin&&(!isPluginName(pin.pluginId)||!/^[0-9a-f]{64}$/.test(pin.sha256)))throw invalidPlugin();
  if(root===undefined){
    if(pin)throw invalidPlugin();
    return registerRundoPlugins([]);
  }
  const uid=process.getuid?.();
  if(uid===undefined||!root||root.length>4096||!isAbsolute(root)||resolve(root)!==root||
     parse(root).root===root||/[\x00-\x1f\x7f]/.test(root))throw invalidPlugin();
  try{
    await verifyAncestorOwnership(root,uid);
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
    if(pin){
      const selected=entries.find(entry=>entry.id===pin.pluginId);
      if(!selected)throw invalidPlugin();
      // Check the pinned trusted entry before any import. The checked directory is
      // administrator-owned; this does not attest to transitive dependencies.
      const bytes=await readFile(selected.path);
      if(bytes.length!==Number(selected.identity.size)||createHash('sha256').update(bytes).digest('hex')!==pin.sha256||
        !same(selected.identity,await inspect(selected.path,uid,false)))throw invalidPlugin();
    }
    const modules:PluginModule[]=[];
    for(const {id,path,identity} of entries.sort((a,b)=>a.id<b.id?-1:a.id===b.id?0:1)){
      await verifyAncestorOwnership(root,uid);
      if(!same(rootIdentity,await inspect(root,uid,true))||!same(identity,await inspect(path,uid,false)))throw invalidPlugin();
      const entry:unknown=(await import(pathToFileURL(path).href)).default;
      if(!same(identity,await inspect(path,uid,false)))throw invalidPlugin();
      modules.push({id,plugin:entry});
    }
    return await registerRundoPlugins(modules);
  }catch{throw invalidPlugin();}
}
