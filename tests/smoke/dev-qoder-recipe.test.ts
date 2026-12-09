import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {lstat,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';

it.skipIf(!['linux','darwin'].includes(process.platform))('launches the selected Qoder recipe without a config file and refuses legacy handshakes',async()=>{
  const tmp=await realpath(await mkdtemp(join(tmpdir(),'rundo-dev-qoder-')));
  const executable=join(tmp,'fixture-qoder');
  const marker=join(tmp,'initialized');
  const unexpected=join(tmp,'unexpected');
  // A synthetic stdio peer, not a vendor binary, tests the exact executable argv.
  await writeFile(executable,`#!/usr/bin/env node
const {createInterface}=require('node:readline'),{writeFileSync}=require('node:fs');
if(JSON.stringify(process.argv.slice(2))!=='["--acp"]')process.exit(1);
createInterface({input:process.stdin}).on('line',line=>{
  const req=JSON.parse(line);
  if(req.method!=='initialize'||req.params?.protocolVersion!==2){
    writeFileSync(${JSON.stringify(unexpected)},'called');
    process.exit(1);
  }
  writeFileSync(${JSON.stringify(marker)},'initialized');
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result:{
    protocolVersion:1,info:{name:'fixture',version:'0.0.1'},capabilities:{},
  }})+'\\n');
});
`,{mode:0o700});
  const child=spawn(process.execPath,[fileURLToPath(new URL('../../scripts/dev.mjs',import.meta.url)),
    '--driver=qoder','--adapter',executable],{env:{PATH:process.env.PATH,HOME:tmp,TMPDIR:tmp,LANG:'C.UTF-8'},
    stdio:['ignore','pipe','pipe']});
  const closed=once(child,'close');
  void closed.catch(()=>{});
  const lines=createInterface({input:child.stdout});
  const timer=AbortSignal.timeout(8000);
  const aborted=once(timer,'abort').then(()=>{throw Error('Development Qoder recipe did not start');});
  void aborted.catch(()=>{});
  try{
    const findReady=async()=>{
      for await(const line of lines)if(line.startsWith('{"ready":true,'))return JSON.parse(line) as {mode:string;chat:string};
      throw Error('Development Qoder recipe exited before startup');
    };
    const ready=await Promise.race([findReady(),aborted]);
    expect(ready.mode).toBe('qoder');
    await expect(lstat(marker)).rejects.toMatchObject({code:'ENOENT'});
    const url=new URL(ready.chat);
    expect(url.hostname).toBe('127.0.0.1');
    const headers={origin:url.origin,'sec-fetch-site':'same-origin','content-type':'application/json'};
    const connected=await fetch(url.origin+'/v1/runtime/dev/connect',{method:'POST',headers,signal:timer,
      body:JSON.stringify({code:url.hash.slice('#rundo-dev='.length)})});
    expect(connected.status).toBe(200);
    const {token}=await connected.json() as {token:string};
    const result=await fetch(url.origin+'/v1/runtime/tasks/agent-readiness',{method:'POST',
      headers:{...headers,authorization:'Bearer rundo-owner-'+token},signal:timer,body:'{}'});
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({registration:'registered',label:'Qoder',handshake:'version_mismatch',authentication:'unknown'});
    expect((await lstat(marker)).isFile()).toBe(true);
    await expect(lstat(unexpected)).rejects.toMatchObject({code:'ENOENT'});
  }finally{
    lines.close();
    child.kill('SIGTERM');
    await closed.catch(()=>{});
    await rm(tmp,{recursive:true,force:true});
  }
},12000);
