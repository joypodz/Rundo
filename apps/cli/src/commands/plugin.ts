import {constants,lstatSync} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {isAbsolute,resolve} from 'node:path';
import {AgentManifest} from '@rundo/protocol/agent';
import {runTrustedLocalPlugin} from '@rundo/agent-drivers/node/local-plugin';

const denied=()=>Error('需要本地已审核、文件摘要锁定的可信插件配置');
type LocalConfig=Readonly<{root:string;entry:string;sha256:string}>;
async function approveFromFile(path:string){
  if(process.platform==='win32'||!isAbsolute(path)||/[\x00-\x1f\x7f]/.test(path)||await realpath(path)!==path)throw denied();
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const pinned=await fd.stat({bigint:true});
    const active=()=>{
      try{
        const current=lstatSync(path,{bigint:true});
        return current.isFile()&&current.nlink===1n&&current.uid===BigInt(process.getuid!())&&(current.mode&0o077n)===0n&&
          [current.dev,current.ino,current.mtimeNs,current.ctimeNs].every((part,index)=>
            part===[pinned.dev,pinned.ino,pinned.mtimeNs,pinned.ctimeNs][index]);
      }catch{return false;}
    };
    if(!active()||pinned.size<2n||pinned.size>4096n)throw denied();
    const data=Buffer.alloc(Number(pinned.size)+1);
    let used=0;
    while(used<data.length){
      const read=await fd.read(data,used,data.length-used,used);
      if(!read.bytesRead)break;
      used+=read.bytesRead;
    }
    if(used!==Number(pinned.size)||!active())throw denied();
    const config:unknown=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(data.subarray(0,used)));
    if(!config||typeof config!=='object')throw denied();
    const keys=Object.keys(config).sort().join(',');
    const fields=config as Record<string,unknown>;
    if(keys==='manifest,root'&&typeof fields.root==='string'&&isAbsolute(fields.root)){
      const manifest=AgentManifest.safeParse(fields.manifest);
      if(!manifest.success||manifest.data.driver!=='local-js')throw denied();
      return {root:fields.root,entry:resolve(fields.root,...manifest.data.entry.split('/')),sha256:manifest.data.sha256,active};
    }
    if(keys!=='entry,root,sha256')throw denied();
    const parsed=config as LocalConfig;
    if(typeof parsed.root!=='string'||typeof parsed.entry!=='string'||typeof parsed.sha256!=='string')throw denied();
    return {...parsed,active};
  }finally{await fd.close();}
}

/** The local operator explicitly invokes pre-reviewed code, never a manifest obtained from Web or chat. */
export async function pluginCommand(args:readonly string[],input:AsyncIterable<Uint8Array>=process.stdin){
  const [action,config,confirmed,...extra]=args;
  if(action!=='run'||!config||confirmed!=='--trusted-local'||extra.length)throw denied();
  const binding=await approveFromFile(config).catch(()=>{throw denied();});
  let used=0;
  const buffers:Uint8Array[]=[];
  for await(const chunk of input){
    if(!(chunk instanceof Uint8Array)||(used+=chunk.byteLength)>8192)throw denied();
    buffers.push(chunk);
  }
  const prompt=new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(buffers,used));
  const text=await runTrustedLocalPlugin(binding,prompt);
  return {text};
}
