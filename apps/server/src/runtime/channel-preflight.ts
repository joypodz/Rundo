import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {constants,type BigIntStats} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import type {Readable} from 'node:stream';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {ExternalScope,Inbound,Principal} from '@rundo/protocol/ingress-contract';
import {parseRuntimeEnvironment} from '@rundo/protocol/runtime-environment';
import {invalidPlugin,isPluginName} from '@rundo/sdk';
import {readInventoryPacket} from './plugin-inventory-wire.ts';

type Verdict='pass'|'mismatch'|'refused';
const recipe=z.strictObject({v:z.literal(1),provider:z.string().max(97),channel:ExternalScope.shape.channel,
  sample:z.int().min(1).max(9999)});
const reply=z.strictObject({nonce:z.uuid(),verdict:z.enum(['pass','mismatch','refused'])});
const unchanged=(a:BigIntStats,b:BigIntStats)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&
  a.uid===b.uid&&a.nlink===b.nlink&&a.size===b.size&&a.ctimeNs===b.ctimeNs&&a.mtimeNs===b.mtimeNs;

/** Unlike the directory loader, never import the plugin here. Hash exactly the captured
 * file bytes; the isolated process receives those bytes, not a path that might be replaced. */
async function pinnedSource(dir:string,id:string,digest:string){
  const uid=process.getuid?.();
  if(uid===undefined||await realpath(dir)!==dir)throw invalidPlugin();
  for(let path=dirname(dir);;path=dirname(path)){
    const st=await lstat(path);
    if(!st.isDirectory()||(st.uid!==0&&st.uid!==uid)||((st.mode&0o022)!==0&&(st.mode&0o1000)===0))
      throw invalidPlugin();
    if(path===dirname(path))break;
  }
  const root=await lstat(dir,{bigint:true}),path=join(dir,id+'.mjs');
  if(!root.isDirectory()||root.uid!==BigInt(uid)||(root.mode&0o022n)!==0n)throw invalidPlugin();
  const entry=await lstat(path,{bigint:true});
  if(!entry.isFile()||entry.nlink!==1n||entry.uid!==BigInt(uid)||(entry.mode&0o022n)!==0n)throw invalidPlugin();
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const st=await file.stat({bigint:true});
    if(!unchanged(st,entry)||st.size<1n||st.size>131072n)
      throw invalidPlugin();
    const bytes=Buffer.alloc(Number(st.size)+1);let n=0;
    while(n<bytes.length){
      const {bytesRead}=await file.read(bytes,n,bytes.length-n,n);
      if(!bytesRead)break;n+=bytesRead;
    }
    if(n!==Number(st.size)||!unchanged(st,await file.stat({bigint:true}))||
      !unchanged(st,await lstat(path,{bigint:true}))||!unchanged(root,await lstat(dir,{bigint:true})))throw invalidPlugin();
    const captured=bytes.subarray(0,n);
    if(createHash('sha256').update(captured).digest('hex')!==digest)throw invalidPlugin();
    return captured.toString('base64');
  }finally{await file.close();}
}

export async function verifyChannel(args:string[],env:NodeJS.ProcessEnv,input:Readable):Promise<Verdict>{
  try{
    const [provider,pin]=args,[pluginId,name,...tail]=(provider??'').split(':');
    if(process.platform!=='linux'||args.length!==2||!isPluginName(pluginId)||!isPluginName(name)||
       tail.length||!pin||!/^[0-9a-f]{64}$/.test(pin)||!provider)throw invalidPlugin();
    const dir=parseRuntimeEnvironment({RUNDO_PLUGINS_DIR:env.RUNDO_PLUGINS_DIR}).pluginsDir;
    if(!dir)throw invalidPlugin();
    // Only a synthetic recipe is accepted, never free-form webhook bytes, headers, URLs or secrets.
    const timeout=setTimeout(()=>input.destroy(invalidPlugin()),5_000);
    let fixture:z.infer<typeof recipe>;
    try{fixture=recipe.parse(await readInventoryPacket(input,512));}finally{clearTimeout(timeout);}
    if(fixture.provider!==provider)throw invalidPlugin();
    const source=await pinnedSource(dir,pluginId,pin),nonce=randomUUID(),tag='synthetic-'+fixture.sample+'-';
    const principal=Principal.parse({tenant:tag+'tenant',actor:tag+'actor'});
    const event=Inbound.parse({channel:fixture.channel,installation:tag+'installation',thread:tag+'thread',
      messageId:tag+'message',text:'Rundo synthetic channel preflight'});
    const payload=JSON.stringify({source,pluginId,provider,nonce,principal,event});
    const node=await realpath(process.execPath);
    const worker=await realpath(fileURLToPath(new URL('./channel-preflight-child.ts',import.meta.url)));
    const sdk=await realpath(fileURLToPath(import.meta.resolve('@rundo/sdk')));
    // A network namespace alone does not hide filesystem-backed Unix sockets. Mount only
    // the runtime libraries, Node and the two trusted modules; never mount the plugin directory.
    const child=spawn('/usr/bin/unshare',['--user','--map-root-user','--net','--pid','--fork','--kill-child=SIGKILL','--',
      '/usr/bin/bwrap','--die-with-parent','--new-session','--cap-drop','ALL','--clearenv',
      '--ro-bind','/lib','/lib','--ro-bind-try','/lib64','/lib64','--ro-bind','/usr/lib','/usr/lib',
      '--ro-bind-try','/usr/lib64','/usr/lib64','--ro-bind',node,'/rundo/node',
      '--ro-bind',sdk,'/rundo/sdk.mts','--ro-bind',worker,'/rundo/preflight.mts','--remount-ro','/','--',
      '/rundo/node','--max-old-space-size=96','--permission','--allow-fs-read=/rundo/sdk.mts',
      '--allow-fs-read=/rundo/preflight.mts','/rundo/preflight.mts'],
      {cwd:'/',env:{},stdio:['pipe','pipe','ignore']});
    const closed=new Promise<boolean>(resolve=>{
      child.once('error',()=>resolve(false));
      child.once('close',(code,signal)=>resolve(code===0&&!signal));
    });
    const deadline=Promise.withResolvers<never>();
    const timer=setTimeout(()=>deadline.reject(invalidPlugin()),5_000);
    try{
      child.stdin.on('error',()=>deadline.reject(invalidPlugin()));child.stdin.end(payload);
      const [raw,ok]=await Promise.race([deadline.promise,Promise.all([readInventoryPacket(child.stdout,192),closed])]);
      const response=reply.parse(raw);
      return ok&&response.nonce===nonce?response.verdict:'refused';
    }finally{
      clearTimeout(timer);child.stdin.destroy();child.stdout.destroy();
      if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
      await closed;
    }
  }catch{return 'refused';}finally{input.destroy();}
}
