import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {lstat,mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

// Exercises the README's built-CLI init and separate source-based Web entry, without using a vendor account.
if(process.platform==='win32')throw Error('This source-start proof requires a Unix-like host');
const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-source-start-')));
const file=(path:string)=>fileURLToPath(new URL(path,import.meta.url));
const executable=await realpath(process.execPath);
try{
  const directory=join(root,'owner'),workspace=join(root,'test-workspace');
  await mkdir(workspace,{mode:0o700});
  const env={HOME:root,PATH:'',LANG:'C.UTF-8',RUNDO_DAEMON_DIR:directory,RUNDO_WEB_ASSETS:'built'};
  const init=await promisify(execFile)(executable,[file('../apps/cli/dist/rundo.mjs'),'daemon','init'],{env,cwd:root,timeout:5000});
  assert.deepEqual(JSON.parse(init.stdout),{ready:true,created:true});
  const tokenFile=join(directory,'local.token');
  assert.equal((await lstat(tokenFile)).mode&0o777,0o600);
  await assert.rejects(lstat(join(directory,'daemon.sock')),{code:'ENOENT'});
  const token=(await readFile(tokenFile,'utf8')).trim();
  const configuration=join(directory,'server.json');
  await writeFile(configuration,JSON.stringify({directory,owner:'local-owner',tenant:'local',port:0,agent:{
    workspace:'disposable',root:workspace,executable,args:[file('../tests/helpers/acp-v2-session-peer.mjs'),'proved-terminal'],
    searchPath:[workspace],
  }}),{mode:0o600,flag:'wx'});
  const child=spawn(executable,[file('../apps/server/src/production-local-cli.ts'),'--config',configuration],
    {env,cwd:root,stdio:['ignore','pipe','pipe']});
  const closed=once(child,'close');
  void closed.catch(()=>{});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  child.stderr.resume();
  const signal=AbortSignal.timeout(12_000);
  try{
    const [line]=await once(lines,'line',{signal});
    const {ready,url}=JSON.parse(line) as {ready:boolean;url:string};
    assert.equal(ready,true);
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/);
    const send=async(path:string,body?:object,authorized=true)=>fetch(url+path,{
      method:body?'POST':'GET',signal,redirect:'error',
      headers:{...(authorized?{authorization:'Bearer rundo-owner-'+token}:{}),'content-type':'application/json'},
      body:body?JSON.stringify(body):undefined,
    });
    assert.equal((await send('/runtime/',undefined,false)).status,200);
    assert.equal((await send('/v1/runtime/tasks',undefined,false)).status,401);
    assert.equal((await send('/v1/tasks',undefined,false)).status,404);
    const response=await send('/v1/runtime/tasks',{text:'synthetic approved text',messageId:randomUUID()});
    assert.equal(response.status,201);
    const {task}=await response.json() as {task:{state:string;id:string;approval:{id:string;actionDigest:string;state:string}}};
    assert.equal(task.state,'queued');
    assert.equal(task.approval.state,'pending');
    const path='/v1/runtime/tasks/'+task.id;
    assert.equal((await send(path+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'})).status,200);
    while(true){
      const {task:{state}}=await (await send(path)).json() as {task:{state:string}};
      if(state==='succeeded')break;
      assert.ok(['queued','submitting','running'].includes(state));
      await delay(50,undefined,{signal});
    }
    const {chunks}=await (await send(path+'/output')).json() as {chunks:{text:string}[]};
    assert.equal(chunks[0]?.text,'fixture output');
    assert.equal((await lstat(join(directory,'runtime.sqlite'))).mode&0o777,0o600);
    child.kill('SIGTERM');assert.deepEqual(await closed,[0,null]);
    console.log('源码启动验收通过：生产 CLI 初始化、独立回环 Web、SQLite 启动审批与合成 ACP 终态。');
  }finally{
    lines.close();
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
    await closed;
  }
}finally{await rm(root,{recursive:true,force:true});}
