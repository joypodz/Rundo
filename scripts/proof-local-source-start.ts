import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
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
const webRollback=args.length===1&&args[0]==='--rollback-web';
const webUp=args.length===1&&args[0]==='--web-up';
const retirement=args.length===1&&args[0]==='--retirement';
const rollback=webRollback||args.length===1&&args[0]==='--rollback';
if(args.length&&!longTurn&&!rollback&&!retirement&&!webUp)throw Error('Usage: node scripts/proof-local-source-start.ts [--long-turn|--rollback|--rollback-web|--retirement|--web-up]');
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
    searchPath:[workspace],...(retirement?{handoffExitProof:true}:{}),...(rollback?{gitRollback:'exclusive-worktree'}:{}),
  }}),{mode:0o600,flag:'wx'});
  if(webUp){
    const missing=join(root,'not-initialized');
    await assert.rejects(run(executable,[bundle,'up','--web'],{
      env:{...env,RUNDO_HOME:missing},cwd:root,timeout:5000,
    }),/未能启动本机生产运行端/);
    await assert.rejects(lstat(missing),{code:'ENOENT'});
  }
  const start=webUp?[bundle,'up','--web']:[file('../apps/server/src/production-local-cli.ts'),'--config',configuration];
  const child=spawn(executable,['--import',guard,...start],{env,cwd:root,stdio:['ignore','pipe','pipe']});
  const closed=once(child,'close');
  void closed.catch(()=>{});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  let blocked='';
  child.stderr.setEncoding('utf8').on('data',chunk=>{
    // Keep only bounded diagnostics from the synthetic process, never its config.
    if(blocked.length<2048)blocked+=String(chunk).slice(0,2048-blocked.length);
  });
  const signal=AbortSignal.timeout(longTurn||webRollback?45_000:12_000);
  try{
    const [line]=await Promise.race([once(lines,'line',{signal}),closed.then(()=>{
      const rejected=blocked.match(/RUNDO_PRODUCTION_IMPORT_GUARD:[^\r\n]{0,200}/)?.[0];
      throw Error(rejected??'The isolated production Web process closed before reporting readiness.');
    })]);
    const {ready,url,chat}=JSON.parse(line) as {ready:boolean;url:string;chat?:string};
    assert.equal(ready,true);
    assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal(chat,webUp?url+'/chat':undefined);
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
    if(webRollback){
      assert.equal(await readFile(tracked,'utf8'),'operator draft\nworker edit\n');
      const detail=await (await send(path)).json() as {task:{rollbackReview?:boolean}};
      assert.equal(detail.task.rollbackReview,true);
      assert.equal((await send(path+'/rollback/preview',{},false)).status,401);
      assert.equal((await send('/v1/runtime/tasks/'+randomUUID()+'/rollback/preview',{})).status,404);
      assert.equal((await send(path+'/rollback/preview',{cwd:workspace})).status,400);
      assert.equal((await send(path+'/rollback/apply',{confirmation:'0'.repeat(64)})).status,409);
      assert.equal((await fetch(url+path+'/rollback/preview',{method:'POST',headers:{
        origin:'https://other.example',authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},body:'{}'})).status,403);
      assert.equal(await readFile(tracked,'utf8'),'operator draft\nworker edit\n');
      const preview=await send(path+'/rollback/preview',{});
      assert.equal(preview.status,200);
      const {files,confirmation}=await preview.json() as {files:string[];confirmation:string};
      assert.deepEqual(files,['tracked.txt']);
      await writeFile(tracked,'later user edit\n');
      assert.equal((await send(path+'/rollback/apply',{confirmation})).status,409);
      assert.equal(await readFile(tracked,'utf8'),'later user edit\n');
      await writeFile(tracked,'operator draft\nworker edit\n');
      if(process.env.RUNDO_BROWSER_TOOL&&process.env.RUNDO_BROWSER_EXECUTABLE){
        const {chromium}=createRequire(join(process.env.RUNDO_BROWSER_TOOL,'proof.cjs'))('playwright-core');
        const browser=await chromium.launch({executablePath:process.env.RUNDO_BROWSER_EXECUTABLE,
          chromiumSandbox:true,headless:true,timeout:12000,args:['--no-proxy-server','--disable-background-networking']});
        try{
          const context=await browser.newContext({serviceWorkers:'block'});
          await context.route('**/*',(route:{request():{url():string};continue():Promise<void>;abort():Promise<void>})=>
            new URL(route.request().url()).origin===url?route.continue():route.abort());
          const page=await context.newPage();
          page.setDefaultTimeout(7000);
          await page.goto(url+'/chat');
          await page.locator('#chat-token').fill(token);
          await page.locator('#chat-connect button').click();
          await page.locator('#chat-message').waitFor();
          await page.locator('#chat-activity').click();
          await page.locator('#chat-activity-rows .item').first().click();
          await page.getByRole('button',{name:'展开完整任务'}).click();
          await page.getByRole('button',{name:'预览回滚'}).click();
          await page.getByText('tracked.txt',{exact:true}).waitFor();
          await page.getByRole('button',{name:'收起预览'}).click();
          assert.equal(await readFile(tracked,'utf8'),'operator draft\nworker edit\n');
          await page.goto(url+'/');
          await page.locator('#token').fill(token);
          await page.locator('#connect button').click();
          await page.locator('#inbox button').first().click();
          await page.getByRole('button',{name:'预览回滚'}).click();
          await page.getByText('tracked.txt',{exact:true}).waitFor();
          await page.getByRole('button',{name:'确认回滚这些文件'}).click();
          await page.getByText('已回滚本次任务的文件修改。',{exact:true}).waitFor();
          console.log('Chromium: chat preview dismissal and Workspace confirmation used the same production rollback.');
        }finally{await browser.close();}
      }else{
        const apply=await send(path+'/rollback/apply',{confirmation});
        assert.equal(apply.status,200);
        assert.deepEqual(await apply.json(),{applied:true});
      }
      assert.equal((await send(path+'/rollback/apply',{confirmation})).status,409);
      assert.equal(await readFile(tracked,'utf8'),'operator draft\n');
      console.log('生产 Web 回滚验收：所有者鉴权、预览明确范围、拒绝陈旧快照、确认后仅执行一次。');
    }else if(rollback){
      assert.equal(await readFile(tracked,'utf8'),'operator draft\nworker edit\n');
      const preview=await run(executable,[bundle,'rollback','preview',task.id],{env,cwd:workspace,timeout:5000});
      const {files,confirmation}=JSON.parse(preview.stdout) as {files:string[];confirmation:string};
      assert.deepEqual(files,['tracked.txt']);
      await run(executable,[bundle,'rollback','apply',task.id,'--confirm',confirmation],{env,cwd:workspace,timeout:5000});
      assert.equal(await readFile(tracked,'utf8'),'operator draft\n');
      console.log('生产登记配置、HTTP 授权任务、ACP 自动快照与构建后 CLI 回滚已联通。');
    }
    if(retirement){
      const db=new DatabaseSync(database,{readOnly:true});
      try{
        while(true){
          const saved=db.prepare(`SELECT r.workspace,r.session_id AS sessionId,r.receipt_id AS receiptId,c.revision
            FROM runtime_acp_retirements r JOIN runtime_tasks t ON t.id=r.task_id AND t.external_id=r.external_id
            JOIN runtime_acp_retirement_configs c ON c.task_id=r.task_id
            WHERE t.id=? AND t.state='succeeded'`).get(task.id);
          if(saved){
            assert.equal(saved.workspace,'disposable');
            assert.equal(saved.sessionId,'fixture-session');
            assert.match(String(saved.receiptId),/^[a-f0-9-]{36}$/);
            assert.match(String(saved.revision),/^[a-f0-9]{64}$/);
            break;
          }
          await delay(50,undefined,{signal});
        }
      }finally{db.close();}
      console.log('生产 ACP 终态与进程退出证据已写入同一任务，并锁定实际登记工作区和配置版本。');
    }
    assert.equal((await lstat(database)).mode&0o777,0o600);
    await assert.rejects(lstat(join(directory,'runtime.sqlite')),{code:'ENOENT'});
    child.kill('SIGTERM');
    assert.doesNotMatch(blocked,/RUNDO_PRODUCTION_IMPORT_GUARD/);
    assert.deepEqual(await closed,[0,null]);
    if(webUp){
      await assert.rejects(fetch(url+'/healthz',{signal:AbortSignal.timeout(1000),redirect:'error'}));
      console.log('构建版 rundo up --web：从其他工作目录前台启动、输出聊天地址、等待审批、处理终态并优雅停止。');
    }
    console.log('源码启动验收通过：生产 CLI 初始化、独立回环 Web、SQLite 启动审批与合成 ACP 终态；生产进程未加载验收替身模块。');
    if(longTurn)console.log('已验证生产 ACP 任务跨过原 30 秒上限后继续运行，并保存真实终态回执。');
  }finally{
    lines.close();
    if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
    await closed;
  }
}finally{await rm(root,{recursive:true,force:true});}
