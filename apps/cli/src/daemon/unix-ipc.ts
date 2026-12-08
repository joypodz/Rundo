import {timingSafeEqual} from 'node:crypto';
import {chmod,lstat,realpath} from 'node:fs/promises';
import {createServer,type Socket} from 'node:net';
import {isAbsolute,join,parse} from 'node:path';
import {localTaskId,localTaskPrompt,type LocalTaskStatus,type LocalTaskOperation} from './runtime-bridge.ts';

const fail=()=>Error('本机 Daemon 套接字配置无效');
const validToken=(token:string)=>typeof token==='string'&&/^[a-f0-9]{64}$/.test(token);
const frameLimit=32_000;
type Frame={op:'ping'}|{op:'task-status'|'task-cancel';id:string}|{op:'task-submit';id:string;text:string};
export function daemonFrame(body:Uint8Array,expected:Uint8Array):Frame|undefined{
  if(body.length>frameLimit||expected.length!==64)return undefined;
  try{
    const line=new TextDecoder('utf-8',{fatal:true}).decode(body);
    if(!line.endsWith('\n')||line.indexOf('\n')!==line.length-1)return undefined;
    const request=JSON.parse(line);
    if(!request||Array.isArray(request)||typeof request!=='object'||!validToken(request.token)||
      !timingSafeEqual(expected,Buffer.from(request.token,'ascii')))return;
    const count=Object.keys(request).length;
    if(count===2&&body.length<=1024&&request.op==='ping')return {op:'ping'};
    if(count===3&&(request.op==='task-status'||request.op==='task-cancel')&&localTaskId(request.id))return {op:request.op,id:request.id};
    if(count===4&&request.op==='task-submit'&&localTaskId(request.id)&&localTaskPrompt(request.text))return {op:'task-submit',id:request.id,text:request.text};
  }catch{return undefined;}
}
export function isDaemonHealthFrame(body:Uint8Array,expected:Uint8Array){
  return daemonFrame(body,expected)?.op==='ping';
}
type Options=Readonly<{directory:string;token:string;taskStatus?:(id:string,operation:LocalTaskOperation,text?:string)=>Promise<LocalTaskStatus|undefined>}>;

/** Local Unix control socket; the optional bridge is restricted to known, authenticated task operations. */
export async function listenUnixDaemonHealth(options:Options){
  const owner=process.getuid?.();
  if(process.platform==='win32'||owner===undefined)throw Error('当前平台需要专用的本机套接字后端');
  const {directory,token}=options;
  if(!isAbsolute(directory)||directory===parse(directory).root||!validToken(token)||
    /[\x00-\x1f\x7f]/.test(directory)||await realpath(directory)!==directory)throw fail();
  const directoryStat=await lstat(directory);
  if(!directoryStat.isDirectory()||directoryStat.uid!==owner||(directoryStat.mode&0o077)!==0)throw fail();
  const path=join(directory,'daemon.sock');
  if(Buffer.byteLength(path)>=100)throw fail();
  const expected=Buffer.from(token,'ascii');
  const open=new Set<Socket>();let ready=false,closing:Promise<void>|undefined;
  const server=createServer({allowHalfOpen:true},socket=>{
    if(!ready||open.size>=16){socket.destroy();return;}
    open.add(socket);socket.once('close',()=>open.delete(socket));
    socket.once('error',()=>socket.destroy());
    socket.setTimeout(1000,()=>socket.destroy());
    let body=Buffer.alloc(0),handled=false;
    socket.on('data',value=>{
      if(handled||body.length+value.length>frameLimit){socket.destroy();return;}
      body=Buffer.concat([body,value]);
      const newline=body.indexOf(10);
      if(newline<0)return;
      handled=true;
      const frame=daemonFrame(body,expected);
      if(frame?.op==='ping'){socket.end('{"ok":true,"transport":"unix"}\n');return;}
      if(!frame||!options.taskStatus){socket.end('{"ok":false}\n');return;}
      // Exactly one request in flight per socket; unauthenticated input never reaches the bridge.
      void Promise.resolve().then(()=>options.taskStatus?.(frame.id,frame.op==='task-submit'?'submit':frame.op==='task-cancel'?'cancel':'status',
        frame.op==='task-submit'?frame.text:undefined)).then(task=>{
        if(!socket.destroyed)socket.end(JSON.stringify(task?{ok:true,task}:{ok:false})+'\n');
      },()=>{if(!socket.destroyed)socket.end('{"ok":false}\n');});
    });
  });
  const close=()=>{
    if(closing)return closing;
    ready=false;
    for(const socket of open)socket.destroy();
    expected.fill(0);
    return closing=new Promise<void>(resolve=>server.close(()=>resolve()));
  };
  try{
    // Never unlink an occupied path (including stale or foreign sockets).
    await new Promise<void>((resolve,reject)=>{
      server.once('error',reject);
      server.listen(path,()=>{server.off('error',reject);resolve();});
    });
    await chmod(path,0o600);
    const current=await lstat(path);
    if(!current.isSocket()||current.uid!==owner||(current.mode&0o077)!==0)throw fail();
    server.on('error',()=>{void close();});
    ready=true;
    return Object.freeze({path,close});
  }catch{
    await close();
    throw fail();
  }
}
