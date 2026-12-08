import {timingSafeEqual} from 'node:crypto';
import {chmod,lstat,realpath} from 'node:fs/promises';
import {createServer,type Socket} from 'node:net';
import {isAbsolute,join,parse} from 'node:path';

const fail=()=>Error('本机 Daemon 套接字配置无效');
const validToken=(token:string)=>typeof token==='string'&&/^[a-f0-9]{64}$/.test(token);
export function isDaemonHealthFrame(body:Uint8Array,expected:Uint8Array){
  if(body.length>1024||expected.length!==64)return false;
  try{
    const line=new TextDecoder('utf-8',{fatal:true}).decode(body);
    if(!line.endsWith('\n')||line.indexOf('\n')!==line.length-1)return false;
    const request=JSON.parse(line);
    return Boolean(request&&!Array.isArray(request)&&typeof request==='object'&&Object.keys(request).length===2&&
      request.op==='ping'&&validToken(request.token)&&timingSafeEqual(expected,Buffer.from(request.token,'ascii')));
  }catch{return false;}
}
type Options=Readonly<{directory:string;token:string}>;

/** Local Unix health control socket. It accepts no execution, paths, task, or asset input. */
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
  const server=createServer(socket=>{
    if(!ready||open.size>=16){socket.destroy();return;}
    open.add(socket);socket.once('close',()=>open.delete(socket));
    socket.once('error',()=>socket.destroy());
    socket.setTimeout(1000,()=>socket.destroy());
    let body=Buffer.alloc(0);
    socket.on('data',value=>{
      if(body.length+value.length>1024){socket.destroy();return;}
      body=Buffer.concat([body,value]);
      const newline=body.indexOf(10);
      if(newline<0)return;
      socket.end(isDaemonHealthFrame(body,expected)?'{"ok":true,"transport":"unix"}\n':'{"ok":false}\n');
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
