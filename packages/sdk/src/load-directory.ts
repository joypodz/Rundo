import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,open,opendir,realpath} from 'node:fs/promises';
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

export type PluginEntryPin=Readonly<{pluginId:string;sha256:string}>;

async function verifyEntryPin(path:string,identity:Identity,sha256:string){
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    if(!same(identity,await file.stat({bigint:true})))throw invalidPlugin();
    // Never follow a replacement link or read unbounded data from a growing file.
    const bytes=Buffer.alloc(Number(identity.size)+1);
    let used=0;
    while(used<bytes.length){
      const {bytesRead}=await file.read(bytes,used,bytes.length-used,used);
      if(!bytesRead)break;
      used+=bytesRead;
    }
    if(used!==Number(identity.size)||!same(identity,await file.stat({bigint:true}))||
       createHash('sha256').update(bytes.subarray(0,used)).digest('hex')!==sha256)throw invalidPlugin();
  }finally{await file.close();}
}

/**
 * Load administrator-trusted code in this process, not a sandbox. Only the selected entry
 * is hashed, not its dependencies. Node subsequently resolves/imports by pathname:
 * concurrent edits by the owning UID or administrator are outside the pin's guarantee.
 */
export async function loadRundoPlugins(env:PluginEnvironment=process.env,pin?:PluginEntryPin){
  let root:string|undefined;
  try{root=parseRuntimeEnvironment({RUNDO_PLUGINS_DIR:env.RUNDO_PLUGINS_DIR}).pluginsDir;}
  catch{throw invalidPlugin();}
  let selected:{id:string;sha256:string}|undefined;
  if(pin!==undefined){
    if(!pin)throw invalidPlugin();
    const {pluginId,sha256}=pin;
    if(!isPluginName(pluginId)||typeof sha256!=='string'||!/^[0-9a-f]{64}$/.test(sha256))throw invalidPlugin();
    selected={id:pluginId,sha256};
  }
  if(root===undefined){
    if(selected)throw invalidPlugin();
    return registerRundoPlugins([]);
  }
  const uid=process.getuid?.();
  if(uid===undefined||!root||root.length>4096||!isAbsolute(root)||resolve(root)!==root||
     parse(root).root===root||/[\x00-\x1f\x7f]/.test(root))throw invalidPlugin();
  try{
    await verifyAncestorOwnership(root,uid);
    const rootIdentity=await inspect(root,uid,true);
    const entries:Array<{id:string;path:string;identity:Identity}>=[];
    if(selected){
      // A deployment pin selects one entry, not every installed admin extension.
      const path=join(root,selected.id+'.mjs'),identity=await inspect(path,uid,false);
      await verifyEntryPin(path,identity,selected.sha256);
      entries.push({id:selected.id,path,identity});
    }else{
      let examined=0;
      for await(const entry of await opendir(root)){
        if(++examined>128)throw invalidPlugin();
        if(!entry.name.endsWith('.mjs'))continue;
        const id=entry.name.slice(0,-4);
        if(entries.length>=32||!isPluginName(id)||!entry.isFile())throw invalidPlugin();
        const path=join(root,entry.name);
        entries.push({id,path,identity:await inspect(path,uid,false)});
      }
    }
    const modules:PluginModule[]=[];
    for(const {id,path,identity} of entries.sort((a,b)=>a.id<b.id?-1:a.id===b.id?0:1)){
      await verifyAncestorOwnership(root,uid);
      if(!same(rootIdentity,await inspect(root,uid,true))||!same(identity,await inspect(path,uid,false)))throw invalidPlugin();
      // A new pin at this pathname must not reuse the previous ESM entry from Node's cache.
      // Relative imports still resolve normally; the pin does not attest their contents.
      const entry:unknown=(await import(pathToFileURL(path).href+(selected?'?rundo-entry-sha256='+selected.sha256:''))).default;
      if(!same(identity,await inspect(path,uid,false)))throw invalidPlugin();
      modules.push({id,plugin:entry});
    }
    return await registerRundoPlugins(modules);
  }catch{throw invalidPlugin();}
}
