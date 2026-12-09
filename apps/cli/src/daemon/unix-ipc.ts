import {chmod,lstat,realpath} from 'node:fs/promises';
import {createServer,type Socket} from 'node:net';
import {isAbsolute,join,parse} from 'node:path';
import {frameLimit,replyToDaemonFrame,validToken,type DaemonBinding} from './ipc-frame.ts';
export {daemonFrame,isDaemonHealthFrame} from './ipc-frame.ts';

const fail=()=>Error('本机 Daemon 套接字配置无效');
/** Local Unix control socket; the optional bridge is restricted to known, authenticated task operations. */
export async function listenUnixDaemonHealth(options:DaemonBinding){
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
      void replyToDaemonFrame(body,expected,options,'unix').then(reply=>{
        if(!socket.destroyed)socket.end(reply);
      });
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
