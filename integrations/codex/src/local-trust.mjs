import {connect} from 'node:net';
import {constants} from 'node:fs';
import {lstat,open,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash,createPrivateKey,createPublicKey,generateKeyPairSync,sign} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const hex64=/^[a-f0-9]{64}$/;
const install=createHash('sha256').update(fileURLToPath(import.meta.url)).digest('hex').slice(0,24);
async function installationKey(root){
  const path=join(root,'plugin-v1-'+install+'.pem');
  async function read(){
    const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
    try{
      const s=await fd.stat();
      if(!s.isFile()||s.uid!==process.getuid?.()||(s.mode&0o077)!==0||s.nlink!==1||s.size>512)throw Error('Private plugin identity unavailable');
      const key=createPrivateKey(await fd.readFile('utf8'));
      if(key.asymmetricKeyType!=='ed25519')throw Error('Unknown plugin identity');
      return key;
    }finally{await fd.close();}
  }
  try{return await read();}catch(error){if(error.code!=='ENOENT')throw error;}
  const {privateKey}=generateKeyPairSync('ed25519');
  await writeFile(path,privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600}).catch(error=>{
    if(error.code!=='EEXIST')throw error;
  });
  return read();
}
async function peer(root,name){
  const address=join(root,name);
  if(Buffer.byteLength(address)>100)return;
  try{
    const stat=await lstat(address);
    if(!stat.isSocket()||stat.uid!==process.getuid?.())return;
  }catch{return;}
  const socket=connect(address);
  let frame='',reader,ready,broken=false;
  const close=()=>socket.destroy();
  socket.setTimeout(900,close);
  socket.on('error',close);socket.on('close',()=>{broken=true;reader?.(undefined);});
  socket.setEncoding('utf8');
  socket.on('data',part=>{
    frame+=part;
    if(frame.length>1024){close();return;}
    const end=frame.indexOf('\n');
    if(end===-1)return;
    if(end!==frame.length-1||ready!==undefined){close();return;}
    let value;
    try{value=JSON.parse(frame);}catch{close();return;}
    frame='';
    if(reader){const push=reader;reader=undefined;push(value);}
    else ready=value;
  });
  function next(){
    if(ready!==undefined){const v=ready;ready=undefined;return Promise.resolve(v);}
    if(broken)return Promise.resolve(undefined);
    return new Promise(resolve=>{reader=resolve;});
  }
  const hello=await next();
  if(!hello||!hex64.test(hello.scope)||!hex64.test(hello.nonce)){close();return;}
  return {close,hello,ask(data){socket.write(JSON.stringify(data)+'\n');return next();}};
}

export async function discoverTrust(privateDirectory){
  const root=await privateDirectory().catch(()=>undefined);
  if(!root)return {state:'offline'};
  const names=(await readdir(root)).filter(name=>/^auto-[a-f0-9]{16}\.sock$/.test(name));
  if(names.length>8)return {state:'multiple'};
  const peers=(await Promise.all(names.map(name=>peer(root,name)))).filter(Boolean);
  try{
    // Choose no workspace silently when two local Rundo instances are available.
    if(peers.length!==1)return {state:peers.length?'multiple':'offline'};
    const [live]=peers;
    const key=await installationKey(root);
    const bytes=Buffer.from('rundo-desktop-v1:'+live.hello.scope+':'+live.hello.nonce);
    return await live.ask({key:createPublicKey(key).export({type:'spki',format:'der'}).toString('base64'),
      signature:sign(null,bytes,key).toString('base64')})??{state:'offline'};
  }finally{for(const live of peers)live.close();}
}
