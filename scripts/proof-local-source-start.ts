import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {lstat,mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

// Exercises the README's built-CLI init and separate source-based Web entry, without using a vendor account.
if(process.platform==='win32')throw Error('This source-start proof requires a Unix-like host');
const args=process.argv.slice(2),longTurn=args.length===1&&args[0]==='--long-turn';
const rollback=args.length===1&&args[0]==='--rollback';
if(args.length&&!longTurn&&!rollback)throw Error('Usage: node scripts/proof-local-source-start.ts [--long-turn|--rollback]');
const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-source-start-')));
const file=(path:string)=>fileURLToPath(new URL(path,import.meta.url));
const executable=await realpath(process.execPath);
const guard=file('./guard-production-imports.mjs'), run=promisify(execFile);
try{
  const directory=join(root,'owner'),workspace=join(root,'test-workspace');
  await mkdir(workspace,{mode:0o700});
  const database=join(directory,'canonical.sqlite');
  const env={HOME:root,PATH:'',LANG:'C.UTF-8',RUNDO_HOME:directory};
  // Prove the preload actually rejects a known preview module, including when application code catches it.
  await assert.rejects(run(executable,['--import',guard,'--input-type=module','--eval',
    'try { await import(process.argv[1]); } catch (error) { console.error(error.message); }',
    new URL('../tests/helpers/protocol/preview.ts',import.meta.url).href],{env,cwd:root,timeout:5000}),
    error=>error instanceof Error&&'stderr' in error&&String(error.stderr).includes('RUNDO_PRODUCTION_IMPORT_GUARD: tests/helpers/protocol/preview.ts'));
  const init=await run(executable,[file('../apps/cli/dist/rundo.mjs'),'daemon','init'],{env,cwd:root,timeout:5000});
  assert.deepEqual(JSON.parse(init.stdout),{ready:true,created:true});
  const set=spawn(executable,[file('../apps/cli/dist/rundo.mjs'),'config','set','RUNDO_DB_URL','--stdin'],
    {env,cwd:root,stdio:['pipe','ignore','inherit']});
  const setClosed=once(set,'close');
  set.stdin.end(pathToFileURL(database).href+'\n');
  assert.deepEqual(await setClosed,[0,null]);
  const recorded=await run(executable,[file('../apps/cli/dist/rundo.mjs'),'config','get','RUNDO_DB_URL'],{env,cwd:root,timeout:5000});
  assert.deepEqual(JSON.parse(recorded.stdout),{key:'RUNDO_DB_URL',source:'file',value:'***'});
  const tokenFile=join(directory,'local.token');
  assert.equal((await lstat(tokenFile)).mode&0o777,0o600);
  await assert.rejects(lstat(join(directory,'daemon.sock')),{code:'ENOENT'});
  const token=(await readFile(tokenFile,'utf8')).trim();
  const configuration=join(directory,'server.json');
  const tracked=join(workspace,'tracked.txt'),bundle=file('../apps/cli/dist/rundo.mjs');
  if(rollback){
    const git=(...args:string[])=>run('git',args,{cwd:workspace,timeout:5000});
    await git('init','-q');await git('config','user.name','Rundo Proof');await git('config','user.email','proof@example.invalid');
    await writeFile(tracked,'committed version\n');await git('add','tracked.txt');await git('commit','-qm','base');
    await writeFile(tracked,'operator draft\n');
  }
  await writeFile(configuration,JSON.stringify({owner:'local-owner',tenant:'local',port:0,agent:{
    workspace:'disposable',root:workspace,executable,args:[file('../tests/helpers/acp-v2-session-peer.mjs'),longTurn?'long-terminal':rollback?'rollback-clear':'proved-terminal'],
    searchPath:[workspace],...(rollback?{gitRollback:'exclusive-worktree'}:{}),
  }}),{mode:0o600,flag:'wx'});
  const child=spawn(executable,['--import',guard,file('../apps/server/src/production-local-cli.ts'),'--config',configuration],
    {env,cwd:root,stdio:['ignore','pipe','pipe']});
  const closed=once(child,'close');
  void closed.catch(()=>{});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  let blocked='';
  child.stderr.setEncoding('utf8').on('data',chunk=>{
    // Keep only bounded diagnostics from the synthetic process, never its config.
    if(blocked.length<2048)blocked+=String(chunk).slice(0,2048-blocked.length);
  });
  const signal=AbortSignal.timeout(longTurn?45_000:12_000);
  try{
    const [line]=await Promise.race([once(lines,'line',{signal}),closed.then(()=>{
      const rejected=blocked.match(/RUNDO_PRODUCTION_IMPORT_GUARD:[^\r\n]{0,200}/)?.[0];
      throw Error(rejected??'The isolated production Web process closed before reporting readiness.');
    })]);
    const {ready,url}=JSON.parse(line) as {ready:boolean;url:string};
    assert.equal(ready,true);
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/);
    const send=async(path:string,body?:object,authorized=true)=>fetch(url+path,{
      method:body?'POST':'GET',signal,redirect:'error',
      headers:{...(authorized?{authorization:'Bearer rundo-owner-'+token}:{}),'content-type':'application/json'},
      body:body?JSON.stringify(body):undefined,
    });
    assert.equal((await send('/',undefined,false)).status,200);
    assert.equal((await send('/chat',undefined,false)).status,200);
    for(const removed of ['/web','/console','/runtime/','/runtime/chat'])
      assert.equal((await send(removed,undefined,false)).status,404);
    assert.equal((await send('/v1/runtime/tasks',undefined,false)).status,401);
    assert.equal((await send('/v1/tasks',undefined,false)).status,404);
    const response=await send('/v1/runtime/tasks',{text:'synthetic approved text',messageId:randomUUID()});
    assert.equal(response.status,201);
    const {task}=await response.json() as {task:{state:string;id:string;approval:{id:string;actionDigest:string;state:string}}};
    assert.equal(task.state,'queued');
    assert.equal(task.approval.state,'pending');
    const path='/v1/runtime/tasks/'+task.id;
    const approvedAt=performance.now();
    assert.equal((await send(path+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'})).status,200);
    let sawRunningPastOldDeadline=false;
    while(true){
      const {task:{state}}=await (await send(path)).json() as {task:{state:string}};
      if(state==='succeeded')break;
      if(state==='running'&&performance.now()-approvedAt>30_000)sawRunningPastOldDeadline=true;
      assert.ok(['queued','submitting','running'].includes(state));
      await delay(longTurn?200:50,undefined,{signal});
    }
    if(longTurn)assert.ok(sawRunningPastOldDeadline,'Must complete, not merely retain a stale running state past the former limit');
    const {chunks}=await (await send(path+'/output')).json() as {chunks:{text:string}[]};
    assert.equal(chunks[0]?.text,'fixture output');
    if(rollback){
      assert.equal(await readFile(tracked,'utf8'),'operator draft\nworker edit\n');
      const preview=await run(executable,[bundle,'rollback','preview',task.id],{env,cwd:workspace,timeout:5000});
      const {files,confirmation}=JSON.parse(preview.stdout) as {files:string[];confirmation:string};
      assert.deepEqual(files,['tracked.txt']);
      await run(executable,[bundle,'rollback','apply',task.id,'--confirm',confirmation],{env,cwd:workspace,timeout:5000});
      assert.equal(await readFile(tracked,'utf8'),'operator draft\n');
      console.log('生产登记配置、HTTP 授权任务、ACP 自动快照与构建后 CLI 回滚已联通。');
    }
    assert.equal((await lstat(database)).mode&0o777,0o600);
    await assert.rejects(lstat(join(directory,'runtime.sqlite')),{code:'ENOENT'});
    child.kill('SIGTERM');
    assert.doesNotMatch(blocked,/RUNDO_PRODUCTION_IMPORT_GUARD/);
    assert.deepEqual(await closed,[0,null]);
    console.log('源码启动验收通过：生产 CLI 初始化、独立回环 Web、SQLite 启动审批与合成 ACP 终态；生产进程未加载验收替身模块。');
    if(longTurn)console.log('已验证生产 ACP 任务跨过原 30 秒上限后继续运行，并保存真实终态回执。');
  }finally{
    lines.close();
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
    await closed;
  }
}finally{await rm(root,{recursive:true,force:true});}
