import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';

it.skipIf(!['linux','darwin'].includes(process.platform))('starts development chat from a flag, without a private config or model service at startup',async()=>{
  const home=await realpath(await mkdtemp(join(tmpdir(),'rundo-chat-flag-')));
  // The registered executable is inert: registration and chat discovery do not start an ACP process.
  const child=spawn(process.execPath,[fileURLToPath(new URL('../../scripts/dev.mjs',import.meta.url)),
    '--driver=custom','--adapter',await realpath(process.execPath),'--chat-model=example:small'],{
    env:{PATH:process.env.PATH,HOME:home,TMPDIR:home,LANG:'C.UTF-8'},stdio:['ignore','pipe','pipe']});
  const closed=once(child,'close');void closed.catch(()=>{});
  const lines=createInterface({input:child.stdout}),deadline=AbortSignal.timeout(8000);
  const expired=once(deadline,'abort').then(()=>{throw Error('Local development did not start');});void expired.catch(()=>{});
  try{
    const ready=await Promise.race([(async()=>{
      for await(const line of lines)if(line.startsWith('{"ready":true,'))return JSON.parse(line) as {mode:string;chat:string};
      throw Error('Local development stopped before startup');
    })(),expired]);
    expect(ready.mode).toBe('custom');
    const url=new URL(ready.chat),headers={origin:url.origin,'sec-fetch-site':'same-origin','content-type':'application/json'};
    const reply=await fetch(url.origin+'/v1/runtime/dev/connect',{method:'POST',headers,signal:deadline,
      body:JSON.stringify({code:url.hash.slice('#rundo-dev='.length)})});
    expect(reply.status).toBe(200);const {token}=await reply.json() as {token:string};
    const cap=await fetch(url.origin+'/v1/runtime/model-chat',{headers:{...headers,authorization:'Bearer rundo-owner-'+token},signal:deadline});
    expect(await cap.json()).toEqual({provider:'ollama',model:'example:small',destination:'http://127.0.0.1:11434'});
  }finally{lines.close();child.kill('SIGTERM');await closed.catch(()=>{});await rm(home,{recursive:true,force:true});}
},12_000);
