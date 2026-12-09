import {createConnection} from 'node:net';
import {lstat,realpath} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute,join,parse,win32} from 'node:path';
import {initLocalToken,readLocalToken} from '@rundo/protocol/local-token';
import {runDeviceRelay} from './device-relay-command.ts';
import {listenUnixDaemonHealth} from './unix-ipc.ts';
import {daemonRuntimeStatus,localTaskId,localTaskPrompt,type LocalTaskStatus,type LocalTaskOperation} from './runtime-bridge.ts';
import {readDaemonResponse,requestFrame,unavailableDaemon as unconfigured,type DaemonBinding} from './ipc-frame.ts';
import {windowsDaemonDirectory,windowsDaemonIpc} from './windows-ipc.ts';

type Binding=DaemonBinding;
type Handle={close():Promise<void>;done?:Promise<void>};
type DaemonPort=Readonly<{
  prepare(directory:string):Promise<{created:boolean}>;
  token(directory:string):Promise<string>;
  listen(binding:Binding):Promise<Handle>;
  probe(binding:Binding):Promise<void>;
  lookup?(binding:Binding,id:string,operation?:LocalTaskOperation,text?:string):Promise<LocalTaskStatus>;
  stdin?():Promise<string>;
  tunnel?(file:string,localToken:string):Promise<{stopped:boolean;lastCommand:number}>;
  stopped(signal?:AbortSignal):Promise<void>;
}>;

async function exchangeUnix(binding:Binding,id?:string,operation:LocalTaskOperation='status',text?:string){
  const owner=process.getuid?.();
  if(owner===undefined||await realpath(binding.directory)!==binding.directory)throw unconfigured();
  const directory=await lstat(binding.directory);
  if(!directory.isDirectory()||directory.uid!==owner||(directory.mode&0o077)!==0)throw unconfigured();
  const path=join(binding.directory,'daemon.sock'),socket=await lstat(path);
  if(!socket.isSocket()||socket.uid!==owner||(socket.mode&0o077)!==0||Buffer.byteLength(path)>=100)throw unconfigured();
  return new Promise<LocalTaskStatus|undefined>((resolve,reject)=>{
    const connection=createConnection(path,()=>connection.end(requestFrame(binding,id,operation,text)));
    connection.setTimeout(1500,()=>connection.destroy(unconfigured()));
    let bytes=0;const chunks:Buffer[]=[];
    connection.on('data',(chunk:Buffer)=>{
      bytes+=chunk.length;
      if(bytes>1024){connection.destroy(unconfigured());return;}
      chunks.push(chunk);
    });
    connection.once('error',()=>reject(unconfigured()));
    connection.once('end',()=>{
      try{resolve(readDaemonResponse(Buffer.concat(chunks),'unix',id,operation));}
      catch{reject(unconfigured());}
    });
  });
}

function waitForStop(signal?:AbortSignal){
  return new Promise<void>(resolve=>{
    const stopped=()=>{
      process.off('SIGTERM',stopped);process.off('SIGINT',stopped);signal?.removeEventListener('abort',stopped);resolve();
    };
    if(signal?.aborted){resolve();return;}
    process.once('SIGTERM',stopped);process.once('SIGINT',stopped);signal?.addEventListener('abort',stopped,{once:true});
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
  port:DaemonPort|undefined=undefined,platform=process.platform,
){
  const [mode,target]=args;
  const windows=platform==='win32';
  const taskOperation=mode==='task-status'||mode==='task-cancel'||mode==='task-submit';
  if(mode==='tunnel'?(args.length!==2||!target||!isAbsolute(target)):
      taskOperation?(args.length!==2||!target||!localTaskId(target)):
      (args.length!==1||!mode||!['init','serve','status'].includes(mode)))
    throw Error('用法：daemon init | serve | status | task-status <任务 ID> | task-cancel <任务 ID> | task-submit <请求 ID> | tunnel <私有配置文件>');
  // Native ACL and DPAPI behavior need a Windows host proof before this is enabled by default.
  if(windows&&env.RUNDO_EXPERIMENTAL_WINDOWS_IPC!=='1')throw Error('Windows Named Pipe 尚在试验验证，默认禁用');
  if(windows&&(mode==='tunnel'||env.RUNDO_DAEMON_RUNTIME_PORT!==undefined||taskOperation))
    throw Error('Windows Named Pipe 目前只支持初始化、探活和服务启动，尚未连接本机任务运行端');
  port??=windows?{...windowsDaemonIpc(),stopped:waitForStop}:defaults;
  const directory=env.RUNDO_DAEMON_DIR??(windows?win32.join(homedir(),'.rundo-ipc'):join(homedir(),'.rundo'));
  if(windows)windowsDaemonDirectory(directory);
  else if(!isAbsolute(directory)||directory===parse(directory).root||/[\x00-\x1f\x7f]/.test(directory))throw unconfigured();
  if(mode==='init')return {ready:true,created:(await port.prepare(directory)).created};
  if(mode==='tunnel'&&!port.tunnel)throw Error('当前平台不支持设备中继配置');
  const token=await port.token(directory);
  if(!/^[a-f0-9]{64}$/.test(token))throw unconfigured();
  if(mode==='tunnel'){if(!port.tunnel||!target)throw unconfigured();return port.tunnel(target,token);}
  const taskStatus=mode==='serve'?daemonRuntimeStatus(env.RUNDO_DAEMON_RUNTIME_PORT,token):undefined;
  const binding=Object.freeze(taskStatus?{directory,token,taskStatus}:{directory,token});
  if(mode==='status'){
    await port.probe(binding);
    return {ready:true,transport:windows?'windows-pipe':'unix'};
  }
  if(taskOperation){
    if(!port.lookup||!target)throw unconfigured();
    // A request reports the server's current state and never treats a cancel intent as completed.
    const operation=mode==='task-submit'?'submit':mode==='task-cancel'?'cancel':'status';
    const text=operation==='submit'?await port.stdin?.():undefined;
    if(operation==='submit'&&!localTaskPrompt(text))throw Error('任务输入无效，请使用同一请求 ID 重试');
    return {task:await port.lookup(binding,target,operation,text)};
  }
  const handle=await port.listen(binding);
  const stop=new AbortController();
  try{await Promise.race([port.stopped(stop.signal),...(handle.done?[handle.done]:[])]);}
  finally{stop.abort();await handle.close();}
  return {stopped:true};
}
