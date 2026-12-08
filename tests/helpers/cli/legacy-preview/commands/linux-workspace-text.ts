import {constants} from 'node:fs';
import {open,readFile,realpath,type FileHandle} from 'node:fs/promises';
import {join} from 'node:path';
import {assessMockWorkspaceRisk} from '../../../../../packages/protocol/src/preview.ts';

const maxBytes=16*1024;
const refuse=()=>new Error('不能安全读取该工作区文本。');
const flags=constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK;
// Linux x64 and arm64 UAPI; Node does not expose O_PATH in fs.constants.
const pathOnly=0o10000000;
const rootOf=(handle:FileHandle)=>'/proc/self/fd/'+handle.fd;
async function mount(handle:FileHandle){
  const info=await readFile('/proc/self/fdinfo/'+handle.fd,'utf8');
  const id=/^mnt_id:\s+(\d+)$/m.exec(info)?.[1];
  if(!id)throw refuse();
  return id;
}

/** Explicit local read-only tool. This is not a process sandbox or a permission to run code. */
export async function readBoundedWorkspaceText(root:string,target:string,checkScope:()=>Promise<void>){
  if(process.platform!=='linux'||!['x64','arm64'].includes(process.arch))throw Error('当前平台仅支持元数据预检，不开放工作区内容读取。');
  const assessment=assessMockWorkspaceRisk({kind:'file',action:'read',path:target});
  if(assessment.decision!=='metadata-only')throw refuse();
  const parts=target.split('/');
  if(parts.length>32)throw refuse();
  const held:FileHandle[]=[];
  try{
    await checkScope();
    const directory=await open(root,flags|constants.O_DIRECTORY);
    held.push(directory);
    // Pin every directory by descriptor and refuse symlinks or mount transitions,
    // rather than validating a path once and reopening it by name.
    const rootMount=await mount(directory);
    if(await realpath(rootOf(directory))!==root)throw refuse();
    let parent=directory;
    for(const part of parts.slice(0,-1)){
      const child=await open(rootOf(parent)+'/'+part,flags|constants.O_DIRECTORY);
      held.push(child);
      if(await mount(child)!==rootMount)throw refuse();
      parent=child;
    }
    // O_PATH pins the inode without opening a device/FIFO. Only after fstat
    // proves a regular file do we reopen that exact descriptor for reading.
    const pinned=await open(rootOf(parent)+'/'+parts.at(-1),pathOnly|constants.O_NOFOLLOW);
    held.push(pinned);
    const canonical=join(root,...parts);
    const first=await pinned.stat({bigint:true});
    if(!first.isFile()||first.nlink!==1n||first.size>BigInt(maxBytes)||
      await mount(pinned)!==rootMount||await realpath(rootOf(pinned))!==canonical)throw refuse();
    await checkScope();
    if(await realpath(rootOf(pinned))!==canonical)throw refuse();
    const file=await open(rootOf(pinned),constants.O_RDONLY|constants.O_NONBLOCK);
    held.push(file);
    const opened=await file.stat({bigint:true});
    if(!opened.isFile()||opened.dev!==first.dev||opened.ino!==first.ino||opened.nlink!==1n)throw refuse();
    const bytes=Buffer.alloc(maxBytes+1);
    let size=0;
    while(size<bytes.length){
      const {bytesRead}=await file.read(bytes,size,bytes.length-size,size);
      if(!bytesRead)break;
      size+=bytesRead;
    }
    if(size>maxBytes||BigInt(size)!==first.size)throw refuse();
    const second=await file.stat({bigint:true});
    if(second.ino!==first.ino||second.dev!==first.dev||second.nlink!==1n||
      second.size!==first.size||second.ctimeNs!==first.ctimeNs||second.mtimeNs!==first.mtimeNs||
      await realpath(rootOf(file))!==canonical)throw refuse();
    await checkScope();
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,size));
    if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))throw refuse();
    return {text,bytes:size,readOnly:true as const};
  }catch{throw refuse();}
  finally{
    for(const descriptor of held.reverse())await descriptor.close().catch(()=>{});
  }
}
