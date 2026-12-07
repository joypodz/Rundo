import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { lstat, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
process.umask(0o077);
// Never share the preview Worker queue with an operator's Codex tasks.
const base=resolve('.rundo-web');
await mkdir(base,{recursive:true,mode:0o700});
const data=join(base,'acceptance-v1');
await mkdir(data,{recursive:true,mode:0o700});
for(const path of [base,data]){
  const info=await lstat(path);
  if(!info.isDirectory() || (info.mode & 0o077)!==0 || (process.getuid && info.uid!==process.getuid())){
    throw new Error('验收数据目录必须是当前用户拥有的私有目录，且不能是符号链接。');
  }
}
const portIndex=process.argv.indexOf('--port');
const port=portIndex===-1 ? process.env.PORT : process.argv[portIndex+1];
if(port!==undefined && (!/^\d+$/.test(port) || Number(port)<1 || Number(port)>65535)) throw new Error('无效端口');
const env={...process.env,PORT:port,RUNDO_DATA_DIR:data,RUNDO_EXECUTOR:'demo',RUNDO_DEMO_MS:'7500'};
delete env.RUNDO_REPO;
const launch=(file:string,args:string[])=>spawn(process.execPath,[fileURLToPath(new URL(file,import.meta.url)),...args],{stdio:'inherit',env});
const worker=launch('./main.ts',['worker']);
const web=launch('./web.ts',[]);
let stopping=false;
const stop=()=>{if(stopping)return;stopping=true;worker.kill('SIGTERM');web.kill('SIGTERM');};
for(const child of [worker,web]){child.once('exit',code=>{if(!stopping && code)process.exitCode=code;stop();});child.once('error',()=>{process.exitCode=1;stop();});}
process.once('SIGTERM',stop);process.once('SIGINT',stop);
