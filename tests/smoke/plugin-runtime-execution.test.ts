import {spawn,execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {copyFile,mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {expect,it,vi} from 'vitest';
import {initLocalToken,readLocalToken} from '../../packages/protocol/src/local/token.ts';

const cli=fileURLToPath(new URL('../../apps/server/src/production-local-cli.ts',import.meta.url));
const run=promisify(execFile);
async function boot(file:string,plugins:string){
  const child=spawn(process.execPath,[cli,'--plugin-config',file],{env:{RUNDO_PLUGINS_DIR:plugins},stdio:['ignore','pipe','pipe']});
  const closed=once(child,'close');
  let stopping:Promise<unknown>|undefined;
  const stop=()=>stopping??=(async()=>{child.kill('SIGTERM');await closed;})();
  try{
    const origin=await new Promise<string>((resolve,reject)=>{
      AbortSignal.timeout(4000).addEventListener('abort',()=>reject(Error('startup timeout')),{once:true});
      child.once('error',reject);child.once('close',()=>reject(Error('early exit')));
      let buffer='';
      child.stdout.on('data',part=>{
        buffer+=String(part);
        const end=buffer.indexOf('\n');
        if(end<0)return;
        try{
          const value=JSON.parse(buffer.slice(0,end));
          if(value.ready!==true||!/^http:\/\/127\.0\.0\.1:\d+$/.test(value.url))throw Error('invalid address');
          resolve(value.url);
        }catch(error){reject(error);}
      });
    });
    return {origin,stop};
  }catch(error){await stop();throw error;}
}

it.skipIf(process.platform==='win32')('runs the pinned hosted driver only after approval and isolates receipts across revisions',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-hosted-plugin-')));
  const plugins=join(root,'plugins'),directory=join(root,'state'),file=join(root,'runtime.json');
  let runtime:Awaited<ReturnType<typeof boot>>|undefined;
  try{
    await mkdir(plugins,{mode:0o700});
    await initLocalToken(directory);
    const token=await readLocalToken(directory);
    const entry=join(plugins,'hosted.mjs'),starts=join(plugins,'starts');
    await copyFile(new URL('../helpers/plugins/hosted.mjs',import.meta.url),entry);
    const entrySha256=createHash('sha256').update(await readFile(entry)).digest('hex');
    const config={directory,tenant:'fixture',owner:'operator',port:0,driver:'hosted:fixture',entrySha256,deploymentRevision:'one'};
    await writeFile(file,JSON.stringify({...config,entrySha256:'0'.repeat(64)}),{mode:0o600});
    await expect(run(process.execPath,[cli,'--plugin-config',file],{env:{RUNDO_PLUGINS_DIR:plugins},timeout:4000})).rejects.toThrow('未能启动');
    await expect(readFile(join(directory,'runtime.sqlite'))).rejects.toMatchObject({code:'ENOENT'});
    await writeFile(file,JSON.stringify(config));
    runtime=await boot(file,plugins);
    const request=(path:string,body?:object,auth=true)=>fetch(runtime!.origin+'/v1/runtime/tasks'+path,{
      method:body?'POST':'GET',signal:AbortSignal.timeout(2500),body:body?JSON.stringify(body):undefined,
      headers:{...(auth?{authorization:'Bearer rundo-owner-'+token}:{}),'content-type':'application/json'},
    });
    const body={messageId:randomUUID(),text:'approved synthetic fixture'};
    const submission=await request('',body);
    expect(submission.status).toBe(201);
    const {task}=await submission.json();
    expect(task.state).toBe('queued');
    expect((await request('',body)).status).toBe(200);
    await expect(readFile(starts)).rejects.toMatchObject({code:'ENOENT'});
    const approve={decision:'approve',approvalId:task.approval.id,actionDigest:task.approval.actionDigest};
    expect((await request('/'+task.id+'/approval',approve,false)).status).toBe(401);
    await expect(readFile(starts)).rejects.toMatchObject({code:'ENOENT'});
    expect((await request('/'+task.id+'/approval',approve)).status).toBe(200);
    await vi.waitFor(async()=>{
      const receipt=await (await request('/'+task.id)).json();
      expect(receipt.task).toMatchObject({state:'succeeded',executionSummary:'<b>synthetic scoped receipt</b>'});
    },{timeout:5000});
    expect(await readFile(starts,'utf8')).toBe(task.id+'\n');
    expect((await request('/'+task.id,undefined,false)).status).toBe(401);
    const uncertainBody={messageId:randomUUID(),text:'uncertain synthetic fixture'};
    const {task:uncertain}=await (await request('',uncertainBody)).json();
    expect((await request('/'+uncertain.id+'/approval',{decision:'approve',approvalId:uncertain.approval.id,
      actionDigest:uncertain.approval.actionDigest})).status).toBe(200);
    const executions=task.id+'\n'+uncertain.id+'\n';
    await vi.waitFor(async()=>expect(await readFile(starts,'utf8')).toBe(executions),{timeout:2500});
    await delay(2300); // The durable recovery probe has become due at least once.
    expect((await request('',uncertainBody)).status).toBe(200);
    expect((await (await request('/'+uncertain.id)).json()).task.state).toBe('submitting');
    expect(await readFile(starts,'utf8')).toBe(executions);
    const {task:pending}=await (await request('',{...body,messageId:randomUUID()})).json();
    await runtime.stop();runtime=undefined;
    await writeFile(file,JSON.stringify({...config,deploymentRevision:'two'}));
    runtime=await boot(file,plugins);
    expect((await request('/'+pending.id+'/approval',{decision:'approve',approvalId:pending.approval.id,
      actionDigest:pending.approval.actionDigest})).status).toBe(404);
    expect(await readFile(starts,'utf8')).toBe(executions);
  }finally{await runtime?.stop();await rm(root,{recursive:true,force:true});}
},15_000);
