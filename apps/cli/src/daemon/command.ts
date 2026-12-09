import {createConnection} from 'node:net';
import {lstat,realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute,join,parse} from 'node:path';
import {initLocalToken,readLocalToken} from '@rundo/protocol/local-token';
import {runDeviceRelay} from './device-relay-command.ts';
import {listenUnixDaemonHealth} from './unix-ipc.ts';
import {daemonRuntimeStatus,localTaskId,localTaskPrompt,readLocalTaskStatus,type LocalTaskStatus,type LocalTaskOperation} from './runtime-bridge.ts';

type Binding=Readonly<{directory:string;token:string;taskStatus?:(id:string,operation:LocalTaskOperation,text?:string)=>Promise<LocalTaskStatus|undefined>}>;
type Handle={close():Promise<void>};
type DaemonPort=Readonly<{
  prepare(directory:string):Promise<{created:boolean}>;
  token(directory:string):Promise<string>;
  listen(binding:Binding):Promise<Handle>;
  probe(binding:Binding):Promise<void>;
  lookup?(binding:Binding,id:string,operation?:LocalTaskOperation,text?:string):Promise<LocalTaskStatus>;
  stdin?():Promise<string>;
  tunnel?(file:string,localToken:string):Promise<{stopped:boolean;lastCommand:number}>;
  stopped():Promise<void>;
}>;
const unconfigured=()=>Error('本机 Daemon 不可用或未授权');

async function exchangeUnix(binding:Binding,id?:string,operation:LocalTaskOperation='status',text?:string){
  const owner=process.getuid?.();
  if(owner===undefined||await realpath(binding.directory)!==binding.directory)throw unconfigured();
  const directory=await lstat(binding.directory);
  if(!directory.isDirectory()||directory.uid!==owner||(directory.mode&0o077)!==0)throw unconfigured();
  const path=join(binding.directory,'daemon.sock'),socket=await lstat(path);
  if(!socket.isSocket()||socket.uid!==owner||(socket.mode&0o077)!==0||Buffer.byteLength(path)>=100)throw unconfigured();
  return new Promise<LocalTaskStatus|undefined>((resolve,reject)=>{
    const payload=id===undefined?{op:'ping',token:binding.token}:{op:operation==='submit'?'task-submit':operation==='cancel'?'task-cancel':'task-status',id,token:binding.token,
      ...(operation==='submit'?{text}:{})};
    const connection=createConnection(path,()=>connection.end(JSON.stringify(payload)+'\n'));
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
        if(!value||typeof value!=='object'||Object.keys(value).length!==2||value.ok!==true)throw unconfigured();
        if(id===undefined){if(value.transport!=='unix')throw unconfigured();resolve(undefined);return;}
        const task=readLocalTaskStatus(value.task,operation==='submit'?undefined:id);
        if(!task)throw unconfigured();
        resolve(task);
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

async function readTaskPrompt(){
  if(process.stdin.isTTY)throw Error('请通过标准输入提供任务内容');
  let bytes=0;const chunks:Buffer[]=[];
  for await(const chunk of process.stdin){
    const buffer=Buffer.from(chunk);
    bytes+=buffer.length;
    if(bytes>12_000)throw Error('任务内容过大');
    chunks.push(buffer);
  }
  return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
}

const defaults:DaemonPort={
  prepare:initLocalToken,
  token:readLocalToken,
  listen:listenUnixDaemonHealth,
  async probe(binding){await exchangeUnix(binding);},
  async lookup(binding,id,operation,text){const task=await exchangeUnix(binding,id,operation,text);if(!task)throw unconfigured();return task;},
  stopped:waitForStop,
  stdin:readTaskPrompt,
  tunnel:runDeviceRelay,
};

export async function daemonCommand(args:readonly string[],env:NodeJS.ProcessEnv=process.env,
  port:DaemonPort=defaults,platform=process.platform,
){
  const [mode,target]=args;
  if((mode==='tunnel'?args.length!==2||!target||!isAbsolute(target):((mode==='task-status'||mode==='task-cancel'||mode==='task-submit')?(args.length!==2||!localTaskId(target)):(args.length!==1||!mode||!['init','serve','status'].includes(mode)))))
    throw Error('用法：daemon init | serve | status | task-status <任务 ID> | task-cancel <任务 ID> | task-submit <请求 ID> | tunnel <私有配置文件>');
  if(platform==='win32')throw Error('Windows Daemon 还需要经过权限验证的 Named Pipe 后端');
  const directory=env.RUNDO_DAEMON_DIR??join(homedir(),'.rundo');
  if(!isAbsolute(directory)||directory===parse(directory).root||/[\x00-\x1f\x7f]/.test(directory))throw unconfigured();
  if(mode==='init')return {ready:true,created:(await port.prepare(directory)).created};
  const token=await port.token(directory);
  if(!/^[a-f0-9]{64}$/.test(token))throw unconfigured();
  if(mode==='tunnel'){if(!port.tunnel||!target)throw unconfigured();return port.tunnel(target,token);}
  const taskStatus=mode==='serve'?daemonRuntimeStatus(env.RUNDO_DAEMON_RUNTIME_PORT,token):undefined;
  const binding=Object.freeze(taskStatus?{directory,token,taskStatus}:{directory,token});
  if(mode==='status'){
    await port.probe(binding);
    return {ready:true,transport:'unix'};
  }
  if(mode==='task-status'||mode==='task-cancel'||mode==='task-submit'){
    if(!port.lookup||!target)throw unconfigured();
    // A request reports the server's current state and never treats a cancel intent as completed.
    const operation=mode==='task-submit'?'submit':mode==='task-cancel'?'cancel':'status';
    const text=operation==='submit'?await port.stdin?.():undefined;
    if(operation==='submit'&&!localTaskPrompt(text))throw Error('任务输入无效，请使用同一请求 ID 重试');
    return {task:await port.lookup(binding,target,operation,text)};
  }
  const handle=await port.listen(binding);
  try{await port.stopped();}
  finally{await handle.close();}
  return {stopped:true};
}
