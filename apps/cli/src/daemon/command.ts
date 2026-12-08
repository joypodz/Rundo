import {createConnection} from 'node:net';
import {lstat,realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute,join,parse} from 'node:path';
import {initLocalPreview,previewToken} from '@rundo/protocol/local-preview';
import {listenUnixDaemonHealth} from './unix-ipc.ts';

type Binding=Readonly<{directory:string;token:string}>;
type Handle={close():Promise<void>};
type DaemonPort=Readonly<{
  prepare(directory:string):Promise<{created:boolean}>;
  token(directory:string):Promise<string>;
  listen(binding:Binding):Promise<Handle>;
  probe(binding:Binding):Promise<void>;
  stopped():Promise<void>;
}>;
const unconfigured=()=>Error('本机 Daemon 不可用或未授权');

async function probeUnix(binding:Binding){
  const owner=process.getuid?.();
  if(owner===undefined||await realpath(binding.directory)!==binding.directory)throw unconfigured();
  const directory=await lstat(binding.directory);
  if(!directory.isDirectory()||directory.uid!==owner||(directory.mode&0o077)!==0)throw unconfigured();
  const path=join(binding.directory,'daemon.sock'),socket=await lstat(path);
  if(!socket.isSocket()||socket.uid!==owner||(socket.mode&0o077)!==0||Buffer.byteLength(path)>=100)throw unconfigured();
  await new Promise<void>((resolve,reject)=>{
    const connection=createConnection(path,()=>connection.end(JSON.stringify({op:'ping',token:binding.token})+'\n'));
    connection.setTimeout(1500,()=>connection.destroy(unconfigured()));
    let bytes=0;const chunks:Buffer[]=[];
    connection.on('data',(chunk:Buffer)=>{
      bytes+=chunk.length;
      if(bytes>1024){connection.destroy(unconfigured());return;}
      chunks.push(chunk);
    });
    connection.once('error',()=>reject(unconfigured()));
    connection.once('end',()=>{
      try{
        const text=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
        const value=JSON.parse(text);
        if(!value||typeof value!=='object'||Object.keys(value).length!==2||value.ok!==true||value.transport!=='unix')throw unconfigured();
        resolve();
      }catch{reject(unconfigured());}
    });
  });
}

function waitForStop(){
  return new Promise<void>(resolve=>{
    const stopped=()=>{
      process.off('SIGTERM',stopped);process.off('SIGINT',stopped);resolve();
    };
    process.once('SIGTERM',stopped);process.once('SIGINT',stopped);
  });
}

const defaults:DaemonPort={
  prepare:directory=>initLocalPreview({RUNDO_DATA_DIR:directory}),
  token:directory=>previewToken({RUNDO_DATA_DIR:directory}),
  listen:listenUnixDaemonHealth,
  probe:probeUnix,
  stopped:waitForStop,
};

export async function daemonCommand(args:readonly string[],env:NodeJS.ProcessEnv=process.env,
  port:DaemonPort=defaults,platform=process.platform,
){
  if(args.length!==1||!['init','serve','status'].includes(args[0]))throw Error('用法：daemon init | serve | status');
  if(platform==='win32')throw Error('Windows Daemon 还需要经过权限验证的 Named Pipe 后端');
  const directory=env.RUNDO_DAEMON_DIR??join(homedir(),'.rundo');
  if(!isAbsolute(directory)||directory===parse(directory).root||/[\x00-\x1f\x7f]/.test(directory))throw unconfigured();
  const mode=args[0];
  if(mode==='init')return {ready:true,created:(await port.prepare(directory)).created};
  const token=await port.token(directory);
  if(!/^[a-f0-9]{64}$/.test(token))throw unconfigured();
  const binding=Object.freeze({directory,token});
  if(mode==='status'){
    await port.probe(binding);
    return {ready:true,transport:'unix'};
  }
  const handle=await port.listen(binding);
  try{await port.stopped();}
  finally{await handle.close();}
  return {stopped:true};
}
