import {createHash,createPublicKey,randomBytes,verify} from 'node:crypto';
import {createServer} from 'node:net';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {constants} from 'node:fs';
import {lstat,mkdir,open,realpath,unlink,writeFile} from 'node:fs/promises';
import {once} from 'node:events';

const hex64=/^[a-f0-9]{64}$/;
const requestLife=60_000;
type Store={read():Promise<string|undefined>;add(id:string):Promise<void>;remove():Promise<void>};
type Reply={state:'offline'|'pending'|'busy'|'blocked';fingerprint?:string}|{state:'ready';code:string};
type Options={scope:string;current():boolean;issue():Promise<string|undefined>;disconnect():void;notice(text:string):void};
const offline={state:'offline'} as const;

export function desktopTrustGate(options:Options,store:Store,clock=()=>performance.now()){
  let pending:{id:string;until:number}|undefined,closed=false,generation=0,editing=false;
  const current=()=>!closed&&options.current();
  const pendingNow=()=>pending&&pending.until>clock()?pending:undefined;
  function challenge(){return {scope:options.scope,nonce:randomBytes(32).toString('hex')};}
  async function authenticate(nonce:string,request:unknown):Promise<Reply>{
    if(!current()||editing||!hex64.test(nonce)||!request||typeof request!=='object'||Object.keys(request).length!==2||
      !('key' in request)||!('signature' in request)||typeof request.key!=='string'||typeof request.signature!=='string'||
      !/^[A-Za-z0-9+/]{59}=$/.test(request.key)||!/^[A-Za-z0-9+/]{86}==$/.test(request.signature))return offline;
    const der=Buffer.from(request.key,'base64'),signature=Buffer.from(request.signature,'base64');
    try{
      const key=createPublicKey({type:'spki',format:'der',key:der});
      if(key.asymmetricKeyType!=='ed25519'||!verify(null,Buffer.from('rundo-desktop-v1:'+options.scope+':'+nonce),key,signature))return offline;
    }catch{return offline;}
    const id=createHash('sha256').update(der).digest('hex'),at=generation;
    let saved;
    try{saved=await store.read();}catch{return {state:'blocked'};}
    if(!current()||editing||at!==generation)return offline;
    if(saved===id){
      const code=await options.issue();
      if(!current()||at!==generation)return offline;
      return code?{state:'ready',code}:{state:'busy'};
    }
    if(saved||pendingNow()?.id&&pendingNow()?.id!==id)return {state:'blocked'};
    if(!pendingNow()){
      pending={id,until:clock()+requestLife};
      options.notice('Codex Rundo 请求连接当前工作区 · 指纹 '+id.slice(0,12)+'。与插件显示一致才按 t 信任；忽略则 60 秒后失效。');
    }
    return {state:'pending',fingerprint:id.slice(0,12)};
  }
  async function confirm(){
    const request=pendingNow();
    if(!current()||!request||editing)return false;
    editing=true;pending=undefined;generation++;
    try{
      if(await store.read()||!current()||request.until<=clock())return false;
      await store.add(request.id);
      return current();
    }finally{editing=false;}
  }
  async function revoke(){
    if(editing)return false;
    editing=true;pending=undefined;generation++;options.disconnect();
    try{await store.remove();return true;}finally{editing=false;}
  }
  return {challenge,authenticate,confirm,revoke,close(){closed=true;pending=undefined;generation++;}};
}

async function privateDirectory(home:string){
  const root=join(home,'.rundo-desktop');
  await mkdir(root,{recursive:true,mode:0o700});
  const s=await lstat(root);
  if(!s.isDirectory()||s.uid!==process.getuid?.()||(s.mode&0o077)!==0||await realpath(root)!==root)throw Error('Desktop directory unavailable');
  return root;
}
function trustFile(root:string,scope:string):Store{
  const path=join(root,'trust-v1-'+scope);
  return {
    async read(){
      const f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW).catch((error:NodeJS.ErrnoException)=>{
        if(error.code==='ENOENT')return undefined;
        throw error;
      });
      if(!f)return;
      try{
        const s=await f.stat();
        if(!s.isFile()||s.uid!==process.getuid?.()||(s.mode&0o077)!==0||s.nlink!==1||s.size!==64)throw Error('Invalid local trust');
        const key=await f.readFile('utf8');
        if(!hex64.test(key))throw Error('Invalid local trust');
        return key;
      }finally{await f.close();}
    },
    async add(id){await writeFile(path,id,{flag:'wx',mode:0o600});},
    async remove(){
      await unlink(path).catch((error:NodeJS.ErrnoException)=>{if(error.code!=='ENOENT')throw error;});
    },
  };
}

/** Local discovery has no web listener and never returns an owner token. It only grants
 * a fresh one-use code to the previously approved installation. */
export async function listenDesktopTrust(options:Options,home=homedir()){
  if(!hex64.test(options.scope))throw Error('Invalid desktop scope');
  const root=await privateDirectory(home),gate=desktopTrustGate(options,trustFile(root,options.scope));
  const address=join(root,'auto-'+randomBytes(8).toString('hex')+'.sock');
  if(Buffer.byteLength(address)>100)throw Error('Desktop path too long');
  const peers=new Set<import('node:net').Socket>();
  const server=createServer(socket=>{
    if(peers.size>=4){socket.destroy();return;}
    peers.add(socket);
    socket.on('error',()=>socket.destroy());socket.on('close',()=>peers.delete(socket));
    socket.setTimeout(2500,()=>socket.destroy());socket.setEncoding('utf8');
    const challenge=gate.challenge();
    socket.write(JSON.stringify(challenge)+'\n');
    let frame='',handled=false;
    socket.on('data',part=>{
      if(handled){socket.destroy();return;}
      frame+=part;
      if(frame.length>320){socket.destroy();return;}
      const end=frame.indexOf('\n');
      if(end===-1)return;
      if(end!==frame.length-1){socket.destroy();return;}
      handled=true;
      let request;
      try{request=JSON.parse(frame);}catch{socket.destroy();return;}
      void gate.authenticate(challenge.nonce,request).then(reply=>{
        if(!socket.destroyed)socket.end(JSON.stringify(reply)+'\n');
      },()=>socket.destroy());
    });
  });
  const ready=once(server,'listening');
  server.listen(address);
  await ready;
  function close(){gate.close();for(const peer of peers)peer.destroy();if(server.listening)server.close();}
  server.on('error',close);
  return {confirm:gate.confirm,revoke:gate.revoke,close};
}
