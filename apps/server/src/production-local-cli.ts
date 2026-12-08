import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {startLocalRuntime} from './runtime-local.ts';

const invalid=()=>Error('无法读取本机生产运行端配置');
async function readConfig(path:string){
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

function termination(){
  let stop!:()=>void;
  const wait=new Promise<void>(resolve=>{
    stop=resolve;
    process.once('SIGINT',stop);
    process.once('SIGTERM',stop);
  });
  return {wait,release(){
    process.off('SIGINT',stop);
    process.off('SIGTERM',stop);
  }};
}

const [option,path,...rest]=process.argv.slice(2);
if(option!=='--config'||!path||rest.length){
  console.error('用法：node apps/server/src/production-local-cli.ts --config <私有配置的物理绝对路径>');
  process.exitCode=1;
}else{
  const stop=termination();
  try{
    const handle=await startLocalRuntime(await readConfig(path));
    try{
      // The address locates the service; the credential and registered paths never leave the host.
      console.log(JSON.stringify({ready:true,url:handle.url}));
      await stop.wait;
    }finally{await handle.close();}
  }catch{
    console.error('未能启动本机生产运行端；请检查私有配置、令牌、Agent 和工作区路径。');
    process.exitCode=1;
  }finally{stop.release();}
}
