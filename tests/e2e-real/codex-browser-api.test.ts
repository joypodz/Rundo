import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';

const optedIn=process.env.RUNDO_TEST_REAL==='1'&&!process.env.CI;
const cli=fileURLToPath(new URL('../../apps/cli/src/production-cli.ts',import.meta.url));
const marker='Rundo ACP local acceptance OK';

it.skipIf(!optedIn)('submits an explicitly approved prompt to real local Codex and verifies its reply',async()=>{
  const adapter=process.env.RUNDO_TEST_CODEX_ADAPTER;
  if(adapter!==undefined&&!isAbsolute(adapter))throw Error('RUNDO_TEST_CODEX_ADAPTER must be an absolute path');
  const workspace=await realpath(await mkdtemp(join(tmpdir(),'rundo-real-test-')));
  const signal=AbortSignal.timeout(95_000);
  const child=spawn(process.execPath,[cli,'try','--codex',...(adapter?['--adapter',adapter]:[])],{
    cwd:workspace,env:{...process.env,TMPDIR:workspace},stdio:['ignore','pipe','ignore'],
  });
  const closed=once(child,'close');
  const output=createInterface({input:child.stdout!});
  try{
    const [line]=await Promise.race([
      once(output,'line',{signal}),
      closed.then(()=>{throw Error('Could not launch local Codex ACP. Check that its adapter is installed and signed in.');}),
    ]);
    const ready=JSON.parse(String(line)) as {ready?:boolean;chat?:string};
    if(!ready.ready||typeof ready.chat!=='string'||!/^http:\/\/127\.0\.0\.1:\d+\/chat#rundo-try=[a-f0-9]{48}$/.test(ready.chat))
      throw Error('Real Codex test expected a one-time loopback launch URL');
    const url=new URL(ready.chat);
    const redeemed=await fetch(url.origin+'/v1/runtime/local-acceptance/connect',{
      method:'POST',headers:{origin:url.origin,'sec-fetch-site':'same-origin','content-type':'application/json'},
      body:JSON.stringify({code:url.hash.slice('#rundo-try='.length)}),signal,redirect:'error',
    });
    expect(redeemed.status).toBe(200);
    const {token}=await redeemed.json() as {token:string};
    const request=(path:string,body?:object)=>fetch(url.origin+path,{
      method:body?'POST':'GET',headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},
      body:body?JSON.stringify(body):undefined,signal,redirect:'error',
    });
    const route='/v1/runtime/tasks';
    const submitted=await request(route,{messageId:crypto.randomUUID(),text:
      'Please reply with exactly the following text and do not use any tools or read/write files: '+marker});
    expect(submitted.status).toBe(201);
    const {task}=await submitted.json() as {task:{id:string;approval:{id:string;state:string;actionDigest:string}}};
    expect(task.approval.state).toBe('pending');
    const path=route+'/'+task.id;
    const approval=await request(path+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,
      decision:'approve'});
    expect(approval.status).toBe(200);
    for(;;){
      const response=await request(path);
      expect(response.status).toBe(200);
      const {task:{state}}=await response.json() as {task:{state:string}};
      if(state==='succeeded')break;
      expect(['queued','submitting','running']).toContain(state);
      await delay(250,undefined,{signal});
    }
    const response=await request(path+'/output');
    expect(response.status).toBe(200);
    const {chunks}=await response.json() as {chunks:Array<{text:string}>};
    // Report a boolean to avoid putting real account output in a test assertion diff.
    expect(chunks.map(chunk=>chunk.text).join('').includes(marker)).toBe(true);
  }finally{
    output.close();
    child.kill('SIGTERM');
    const force=setTimeout(()=>child.kill('SIGKILL'),2_000);
    try{await closed.catch(()=>undefined);}finally{clearTimeout(force);await rm(workspace,{recursive:true,force:true});}
  }
});
