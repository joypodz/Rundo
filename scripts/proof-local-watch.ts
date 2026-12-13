import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {lstat,mkdir,mkdtemp,realpath,rm,stat,utimes,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {initLocalToken,readLocalToken} from '../packages/protocol/src/local/token.ts';

// In the clean verifier this is an archived checkout. No source bytes are modified.
const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-local-watch-')));
const file=new URL('../apps/server/src/runtime/local-command.ts',import.meta.url);
const repo=fileURLToPath(new URL('../',import.meta.url));
const times=await stat(file);
const home=join(root,'state'),cwd=join(root,'workspace'),marker=join(root,'agent-called');
await mkdir(cwd);
await initLocalToken(home);
const token=await readLocalToken(home);
const executable=join(root,'unused-agent');
await writeFile(executable,'#!/bin/sh\n: > '+JSON.stringify(marker)+'\n',{mode:0o700,flag:'wx'});
await writeFile(join(home,'server.json'),JSON.stringify({directory:home,owner:'fixture',tenant:'test',port:0,
  agent:{workspace:'test',root:cwd,executable,args:[]}}),{mode:0o600,flag:'wx'});
const command='dev';
const child=spawn(process.execPath,[fileURLToPath(new URL('./dev.mjs',import.meta.url)),'--driver=registered'],{cwd:repo,detached:true,
  env:{PATH:process.env.PATH,HOME:root,TMPDIR:root,LANG:'C.UTF-8',RUNDO_HOME:home},stdio:['ignore','pipe','pipe']});
const closed=once(child,'close');
void closed.catch(()=>{});
const output=createInterface({input:child.stdout,crlfDelay:Infinity});
const lines=output[Symbol.asyncIterator]();
let stderr='';
child.stderr.setEncoding('utf8').on('data',data=>{if(stderr.length<2048)stderr+=String(data).slice(0,2048-stderr.length);});
const timer=AbortSignal.timeout(20_000);
const timedOut=once(timer,'abort').then(()=>{throw Error('Watch did not report readiness. '+stderr);});
void timedOut.catch(()=>{});
async function ready(){
  for(;;){
    const line=await Promise.race([lines.next(),timedOut]);
    if(line.done)throw Error('Watch exited before reporting readiness. '+stderr);
    if(!String(line.value).startsWith('{"ready":true,'))continue;
    const value=JSON.parse(line.value) as {url:string;chat:string};
    assert.match(value.url,/^http:\/\/127\.0\.0\.1:\d+$/);
    const chat=new URL(value.chat);
    assert.equal(chat.origin+chat.pathname,value.url+'/chat');
    assert.match(chat.hash,/^#rundo-dev=[a-f0-9]{48}$/);
    return {url:value.url,code:chat.hash.slice('#rundo-dev='.length)};
  }
}
async function redeem(url:string,code:string){
  const response=await fetch(url+'/v1/runtime/dev/connect',{method:'POST',signal:timer,redirect:'error',
    headers:{origin:url,'sec-fetch-site':'same-origin','content-type':'application/json'},body:JSON.stringify({code})});
  assert.equal(response.status,200);
  const {token}=await response.json() as {token:string};
  assert.match(token,/^[a-f0-9]{64}$/);
  return token;
}
let stopped=false;
try{
  const {url:first,code:firstCode}=await ready();
  const oldDevToken=await redeem(first,firstCode);
  const task=await fetch(first+'/v1/runtime/tasks',{
    method:'POST',signal:timer,redirect:'error',headers:{authorization:'Bearer rundo-owner-'+token,
      'content-type':'application/json'},body:JSON.stringify({messageId:crypto.randomUUID(),text:'Pending task remains pending'}),
  });
  assert.equal(task.status,201);
  const {task:{id}}=await task.json() as {task:{id:string}};
  await utimes(file,times.atime,new Date());
  const {url:second,code:secondCode}=await ready();
  if(first!==second)await assert.rejects(fetch(first+'/chat',{signal:timer,redirect:'error'}));
  assert.equal((await fetch(second+'/chat',{signal:timer,redirect:'error'})).status,200);
  const taskURL=second+'/v1/runtime/tasks/'+id;
  const lookup=(devToken:string)=>fetch(taskURL,{signal:timer,redirect:'error',
    headers:{authorization:'Bearer rundo-owner-'+devToken,'sec-fetch-site':'same-origin'}});
  assert.equal((await lookup(oldDevToken)).status,401);
  const status=await lookup(await redeem(second,secondCode));
  assert.equal(status.status,200);
  assert.equal((await status.json() as {task:{approval:{state:string}}}).task.approval.state,'pending');
  await assert.rejects(lstat(marker),{code:'ENOENT'});
  assert.doesNotMatch(stderr,/PORT_IN_USE/);
  process.kill(-child.pid!,'SIGTERM');
  await closed;
  stopped=true;
  // The package runner may exit slightly before its supervised child completes shutdown.
  for(let i=0;i<80;i++){
    if(!await fetch(second+'/chat',{signal:timer,redirect:'error'}).then(()=>true,()=>false))break;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  await assert.rejects(fetch(second+'/chat',{signal:timer,redirect:'error'}));
  console.log('pnpm '+command+'：服务端源码变动后自动重启，继续使用原开发账本，未执行待审批任务，停止后监听端口已关闭。');
}finally{
  output.close();
  if(!stopped&&child.pid!==undefined){
    try{process.kill(-child.pid,'SIGKILL');}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}
    await closed.catch(()=>{});
  }
  await utimes(file,times.atime,times.mtime);
  await rm(root,{recursive:true,force:true});
}
