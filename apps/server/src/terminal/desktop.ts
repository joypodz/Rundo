// The terminal owns the lifetime. One authenticated socket carries scoped desktop commands.
// No listener is created until the operator presses d. No HTTP, login token or project path crosses it.
import {createServer,type Socket} from 'node:net';
import {randomBytes,randomInt,timingSafeEqual} from 'node:crypto';
import {once} from 'node:events';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {lstat,mkdir,realpath} from 'node:fs/promises';
import {desktopPairMs,desktopPairing,desktopRequest,desktopTargets,desktopViewMs,type DesktopChatRequest} from '@rundo/core';

type Chat=(request:DesktopChatRequest)=>Promise<object>;
type Host=Readonly<{activity(targets?:boolean):unknown;chat?:Chat;open(draft?:string,target?:string):void|false;closed():void}>;
const frameLimit=32768;
const fail=()=>Error('本机桌面连接不可用，请检查私有目录或重新配对。');

type DesktopRuntime=Readonly<{
  url:string;
  access:{mode?:'dev'|'browser';issueDesktop(draft?:string,select?:()=>string|undefined):string;revokeDesktop():void};
  activity(targetFor?:(id:string)=>string):unknown;chat?:(current:()=>boolean)=>Chat;current():boolean;
  launch(link:string):void;closed():void;
}>;
/** Keep the one-use link in the terminal process. The MCP application only
 * learns that the launch was requested, never the grant or the browser URL. */
export function pairRuntimeView(runtime:DesktopRuntime,home?:string){
  if(!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(runtime.url))throw fail();
  const targets=desktopTargets(()=>randomBytes(16).toString('hex'));
  const activity=(includeTargets=false)=>{
    if(!runtime.current())throw fail();
    if(includeTargets)return targets.capture(key=>runtime.activity(key));
    return runtime.activity();
  };
  let active=true;
  return pairDesktop({
    activity,chat:runtime.chat?.(()=>active&&runtime.current()),
    open(draft,target){
      let select:(()=>string|undefined)|undefined;
      if(target){
        const id=targets.find(target);
        if(!id)return false;
        select=()=>{
          activity(true); // Recheck the pinned workspace and refresh membership, including at redemption.
          return targets.find(target)===id?id:undefined;
        };
        if(!select())return false;
      }else activity();
      const grant=runtime.access.issueDesktop(draft,select);
      if(!/^[a-f0-9]{48}$/.test(grant))throw fail();
      runtime.launch(runtime.url+(runtime.access.mode==='browser'?'/chat#rundo-open=':'/chat#rundo-dev=')+grant);
    },
    closed(){
      active=false;targets.clear();
      runtime.access.revokeDesktop();
      runtime.closed();
    },
  },home);
}

export async function pairDesktop(host:Host,home=homedir()){
  const root=join(home,'.rundo-desktop');
  await mkdir(root,{recursive:true,mode:0o700});
  const state=await lstat(root);
  if(!state.isDirectory()||state.uid!==process.getuid?.()||(state.mode&0o077)!==0||await realpath(root)!==root)throw fail();
  const slot=String(randomInt(1000,10000)),secret=String(randomInt(10_000_000,100_000_000));
  const address=join(root,'view-'+slot+'.sock');
  if(Buffer.byteLength(address)>100)throw fail();
  const policy=desktopPairing(()=>performance.now()),clients=new Set<Socket>();
  let peer:Socket|undefined,done=false,timer:ReturnType<typeof setTimeout>;
  function close(){
    if(done)return;
    done=true;policy.close();clearTimeout(timer);
    for(const socket of clients)socket.destroy();
    if(server.listening)server.close();
    host.closed();
  }
  const server=createServer(socket=>{
    if(peer||clients.size>=4||!policy.active()){socket.destroy();return;}
    clients.add(socket);
    socket.setTimeout(5000,()=>socket.destroy());
    socket.on('error',()=>socket.destroy());
    socket.on('close',()=>{clients.delete(socket);if(peer===socket)close();});
    let frame='',lastRead=-Infinity,lastChat=-Infinity,rejected=false,pending=false;
    socket.setEncoding('utf8');
    socket.on('data',part=>{
      if(done||rejected||pending||!policy.active()||socket.destroyed){socket.destroy();return;}
      frame+=part;
      if(Buffer.byteLength(frame)>frameLimit){socket.destroy();return;}
      if(!frame.includes('\n'))return;
      if(frame.indexOf('\n')!==frame.length-1){socket.destroy();return;}
      const line=frame.slice(0,-1);frame='';
      const reply=(data:object)=>{
        if(!socket.write(JSON.stringify(data)+'\n'))socket.destroy();
      };
      if(peer!==socket){
        const matches=/^\d{8}$/.test(line)&&timingSafeEqual(Buffer.from(line),Buffer.from(secret));
        if(peer||!policy.accept(matches)){
          rejected=true;socket.end('{"ok":false}\n');
          if(!policy.active())close();
          return;
        }
        peer=socket;
        socket.setTimeout(0);clearTimeout(timer);timer=setTimeout(close,desktopViewMs);
        for(const other of clients)if(other!==socket)other.destroy();
        reply({ok:true});return;
      }
      try{
        const request=desktopRequest(JSON.parse(line));
        if(!request||!policy.allow(request)){reply({ok:false});return;}
        const now=performance.now();
        if(request.type==='status'){
          if(now-lastRead<200){reply({ok:false});return;}
          lastRead=now;
          reply({ok:true,items:host.activity(request.targets),...(request.chat&&host.chat?{chat:true}:{})});
        }else if(request.type!=='open'){
          if(!host.chat){reply({ok:false,reason:'unavailable'});return;}
          if(now-lastChat<100){reply({ok:false,busy:true});return;}
          lastChat=now;pending=true;
          void host.chat(request).then(data=>{
            if(!done&&policy.active()){pending=false;reply(data);}
          },close);
        }else{
          const result=request.target?host.open(undefined,request.target):host.open(request.draft);
          reply(result===false?{ok:false,expired:true}:{ok:true});
        }
      }catch{close();}
    });
  });
  server.maxConnections=4;
  const listening=once(server,'listening');
  server.listen(address);
  try{await listening;}catch{throw fail();}
  server.on('error',close);
  timer=setTimeout(close,desktopPairMs);
  return Object.freeze({code:slot+secret,close});
}
