import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {errorCode,LocalStartupFailure,startupStep} from './startup-error.ts';

const invalid=()=>new LocalStartupFailure('CONFIG_ACCESS');
export async function readConfig(path:string){
  const bytes=await startupStep('CONFIG_ACCESS',async()=>{
    if(!isAbsolute(path))throw invalid();
    const physical=await realpath(path).catch(error=>{
      if(errorCode(error)==='ENOENT')throw new LocalStartupFailure('CONFIG_MISSING');
      throw invalid();
    });
    if(physical!==path)throw invalid();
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
      return buffer.subarray(0,offset);
    }finally{await fd.close();}
  });
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)) as unknown;}
  catch{throw new LocalStartupFailure('CONFIG_JSON');}
  finally{bytes.fill(0);}
}
