import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {isAbsolute} from 'node:path';

const invalid=()=>Error('无法读取本机生产运行端配置');
export async function readConfig(path:string){
  if(!isAbsolute(path)||await realpath(path)!==path)throw invalid();
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const info=await fd.stat();
    if(!info.isFile()||info.uid!==process.getuid?.()||info.nlink!==1||(info.mode&0o077)!==0||
      info.size<2||info.size>8192)throw invalid();
    const buffer=Buffer.alloc(8193);
    let offset=0;
    while(offset<buffer.length){
      const {bytesRead}=await fd.read(buffer,offset,buffer.length-offset,null);
      if(bytesRead===0)break;
      offset+=bytesRead;
    }
    if(offset!==info.size)throw invalid();
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,offset)));
  }finally{await fd.close();}
}
