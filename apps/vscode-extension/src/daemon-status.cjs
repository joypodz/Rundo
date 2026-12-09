'use strict';

const {constants}=require('node:fs');
const fs=require('node:fs/promises');
const {createConnection}=require('node:net');
const {homedir}=require('node:os');
const {dirname,isAbsolute,join,parse}=require('node:path');

const unavailable=()=>new Error('Local Rundo task status is unavailable.');
const isTaskId=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const states=new Set(['queued','submitting','running','cancel_requested','succeeded','failed','cancelled']);

function privateTo(stat,owner){return stat.uid===owner&&(stat.mode&0o077)===0;}

// Checking the private directory alone would miss a replaceable parent path.
// Root-owned sticky parents (such as /tmp) prevent other users from moving an owner's entry.
async function checkParents(directory,owner,stat){
  for(let child=directory;child!==dirname(child);){
    child=dirname(child);
    const parent=await stat(child);
    if(!parent.isDirectory()||(parent.uid!==owner&&parent.uid!==0)||
      ((parent.mode&0o022)!==0&&!(parent.uid===0&&(parent.mode&0o1000)!==0)))throw unavailable();
  }
}

/** Read one cursor-free status frame. No HTTP fallback, task mutation, workspace data or token storage. */
async function daemonTaskStatus(id,env=process.env,io={...fs,createConnection,homedir,getuid:process.getuid}){
  if(!isTaskId(id)||!io.getuid)throw unavailable();
  const owner=io.getuid();
  if(env.RUNDO_HOME!==undefined&&env.RUNDO_DAEMON_DIR!==undefined&&env.RUNDO_HOME!==env.RUNDO_DAEMON_DIR)
    throw unavailable();
  const directory=env.RUNDO_HOME??env.RUNDO_DAEMON_DIR??join(io.homedir(),'.rundo');
  try{
    if(!isAbsolute(directory)||directory===parse(directory).root||/[\x00-\x1f\x7f]/.test(directory)||
      await io.realpath(directory)!==directory)throw unavailable();
    const dir=await io.lstat(directory),socketPath=join(directory,'daemon.sock');
    if(!dir.isDirectory()||!privateTo(dir,owner)||Buffer.byteLength(socketPath)>=100)throw unavailable();
    await checkParents(directory,owner,io.lstat);
    const socket=await io.lstat(socketPath);
    if(!socket.isSocket()||!privateTo(socket,owner))throw unavailable();
    const file=await io.open(join(directory,'local.token'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    let token;
    try{
      const stat=await file.stat();
      if(!stat.isFile()||!privateTo(stat,owner)||stat.size!==65)throw unavailable();
      const bytes=Buffer.alloc(66);
      try{
        let length=0;
        while(length<bytes.length){
          const {bytesRead}=await file.read(bytes,length,bytes.length-length,null);
          if(!bytesRead)break;
          length+=bytesRead;
        }
        const line=bytes.subarray(0,length).toString('utf8');
        if(!/^[a-f0-9]{64}\n$/.test(line))throw unavailable();
        token=line.slice(0,-1);
      }finally{bytes.fill(0);}
    }finally{await file.close();}
    return await new Promise((resolve,reject)=>{
      const client=io.createConnection(socketPath);
      const timer=setTimeout(()=>client.destroy(unavailable()),1500);
      let size=0;const chunks=[];
      client.once('connect',()=>client.end(JSON.stringify({op:'task-status',id,token})+'\n'));
      client.on('data',chunk=>{
        size+=chunk.length;
        if(size>1024)client.destroy(unavailable());else chunks.push(chunk);
      });
      client.once('error',()=>{clearTimeout(timer);reject(unavailable());});
      client.once('close',()=>{clearTimeout(timer);reject(unavailable());});
      client.once('end',()=>{
        clearTimeout(timer);
        try{
          const line=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
          if(!line.endsWith('\n')||line.indexOf('\n')!==line.length-1)throw unavailable();
          const result=JSON.parse(line),task=result?.task;
          if(result?.ok!==true||Object.keys(result).length!==2||!task||
            task.id!==id||!states.has(task.state)||typeof task.cancellationRequested!=='boolean')throw unavailable();
          resolve({state:task.state,cancellationRequested:task.cancellationRequested});
        }catch{reject(unavailable());}
      });
    });
  }catch{throw unavailable();}
}

module.exports={daemonTaskStatus,isTaskId};
