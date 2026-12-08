import {fork} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,mkdtemp,open,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {extname,isAbsolute,join,relative,sep} from 'node:path';

type Binding=Readonly<{root:string;entry:string;sha256:string;active:()=>boolean}>;
const maxSource=128*1024;
const unavailable=()=>Error('已登记的本机插件不可用');
const safe=(value:string)=>typeof value==='string'&&!/[\x00-\x1f\x7f]/.test(value)&&isAbsolute(value);
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const identity=(a:Readonly<{ino:bigint;dev:bigint}>,b:Readonly<{ino:bigint;dev:bigint}>)=>a.ino===b.ino&&a.dev===b.dev;

async function pin(binding:Binding){
  const {root,entry,sha256,active}=binding;
  if(!active()||!safe(root)||!safe(entry)||!['.mjs','.cjs'].includes(extname(entry))||
    !/^[a-f0-9]{64}$/.test(sha256))throw unavailable();
  const path=relative(root,entry);
  if(!path||isAbsolute(path)||path.split(sep).some(part=>!part||part.startsWith('.'))||
    await realpath(root)!==root||await realpath(entry)!==entry)throw unavailable();
  const directory=await lstat(root,{bigint:true}),before=await lstat(entry,{bigint:true});
  if(!directory.isDirectory()||!before.isFile()||before.nlink!==1n)throw unavailable();
  const file=await open(entry,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const opened=await file.stat({bigint:true});
    if(!opened.isFile()||opened.nlink!==1n||!identity(before,opened)||opened.size<1n||opened.size>BigInt(maxSource)||
      await realpath(entry)!==entry||!identity(directory,await lstat(root,{bigint:true})))throw unavailable();
    const bytes=Buffer.alloc(Number(opened.size)+1);
    let used=0;
    while(used<bytes.length){
      const step=await file.read(bytes,used,bytes.length-used,used);
      if(!step.bytesRead)break;
      used+=step.bytesRead;
    }
    const data=bytes.subarray(0,used),after=await file.stat({bigint:true});
    if(used!==Number(opened.size)||opened.mtimeNs!==after.mtimeNs||opened.ctimeNs!==after.ctimeNs||hash(data)!==sha256||!active())
      throw unavailable();
    return data;
  }finally{await file.close();}
}

function reply(value:unknown,id:string){
  if(!value||typeof value!=='object')return undefined;
  const row=value as Record<string,unknown>;
  if(Object.keys(row).sort().join(',')!=='id,text,v'||row.v!==1||row.id!==id||typeof row.text!=='string'||
    Buffer.byteLength(row.text)>8192||row.text.includes('\u0000'))return undefined;
  return row.text;
}

/** Run one explicitly approved, self-contained and trusted plugin. This is process isolation, not an OS sandbox. */
export async function runTrustedLocalPlugin(binding:Binding,prompt:string,timeoutMs=2000):Promise<string>{
  if(typeof prompt!=='string'||!prompt.trim()||Buffer.byteLength(prompt)>8192||
    !Number.isSafeInteger(timeoutMs)||timeoutMs<10||timeoutMs>5000)throw unavailable();
  const data=await pin(binding).catch(()=>{throw unavailable();});
  const scratch=await mkdtemp(join(await realpath(tmpdir()),'rundo-plugin-'));
  try{
    // Execute only the exact approved bytes, not the mutable path read during enrolment.
    const target=join(scratch,'entry'+extname(binding.entry));
    await writeFile(target,data,{mode:0o400,flag:'wx'});
    if(!binding.active())throw unavailable();
    const id=randomUUID();
    const child=fork(target,[],{cwd:scratch,env:{},execArgv:['--max-old-space-size=64'],
      stdio:['ignore','ignore','ignore','ipc'],serialization:'json'});
    return await new Promise<string>((resolve,reject)=>{
      let outcome:string|undefined,finished=false,closing=false;
      const timer=setTimeout(()=>stop(),timeoutMs);
      const guard=setInterval(()=>{try{if(!binding.active())stop();}catch{stop();}},25);
      function stop(value?:string){
        if(closing||finished)return;
        closing=true;outcome=value;
        child.kill('SIGKILL');
      }
      function finish(){
        if(finished)return;
        finished=true;clearTimeout(timer);clearInterval(guard);
        let active=false;
        try{active=binding.active();}catch{/* A lost grant cannot yield a result. */}
        if(outcome===undefined||!active)reject(unavailable());
        else resolve(outcome);
      }
      child.once('exit',finish);
      child.once('error',()=>{stop();if(child.pid===undefined)finish();});
      child.once('message',message=>stop(reply(message,id)));
      child.send({v:1,id,prompt},err=>{if(err)stop();});
    });
  }finally{await rm(scratch,{recursive:true,force:true});}
}
