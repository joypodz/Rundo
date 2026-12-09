import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const files=(name:string)=>new URL(name,import.meta.url);
const browserTool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
assert.equal(Boolean(browserTool),Boolean(executablePath),'Set both browser proof paths or neither.');
const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-try-proof-')));
const preserved=join(root,'existing'),scratch=join(root,'scratch'),log=join(root,'calls');
const adapter=join(root,'synthetic-adapter.mjs');
const peer=files('../tests/helpers/acp-authenticated-session-peer.mjs').href;
let child:ReturnType<typeof spawn>|undefined,closed:Promise<unknown[]>|undefined,stopped=false;
try{
  await mkdir(scratch);await mkdir(preserved);
  await writeFile(join(preserved,'server.json'),'must not be read or replaced');
  await writeFile(adapter,'process.argv.push("authenticated",'+JSON.stringify(log)+'); await import('+JSON.stringify(peer)+');',{flag:'wx',mode:0o600});
  child=spawn(process.execPath,[fileURLToPath(files('../apps/cli/src/production-cli.ts')),'try','--codex','--adapter',adapter],{
    env:{HOME:root,TMPDIR:scratch,LANG:'C.UTF-8',PATH:'',RUNDO_HOME:preserved,
      RUNDO_DB_URL:'ignored-deployment-config',RUNDO_PLUGINS_DIR:'/not-read'},
    cwd:root,stdio:['ignore','pipe','inherit'],
  });
  closed=once(child,'close');
  const output=createInterface({input:child.stdout!});
  const timeout=AbortSignal.timeout(20_000);
  const [line]=await Promise.race([once(output,'line',{signal:timeout}),closed.then(()=>{throw Error('Acceptance command exited before connecting');})]);
  const {ready,chat,expiresInSeconds}=JSON.parse(String(line)) as {ready:boolean;chat:string;expiresInSeconds:number};
  assert.equal(ready,true);assert.equal(expiresInSeconds,300);
  assert.match(chat,/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/chat#rundo-try=[a-f0-9]{48}$/);
  const url=new URL(chat),code=url.hash.slice('#rundo-try='.length);
  assert.equal((await readdir(scratch)).length,1);
  assert.equal(await readFile(join(preserved,'server.json'),'utf8'),'must not be read or replaced');
  await assert.rejects(readFile(log),{code:'ENOENT'});
  const redeem=()=>fetch(url.origin+'/v1/runtime/local-acceptance/connect',{
    method:'POST',headers:{origin:url.origin,'sec-fetch-site':'same-origin','content-type':'application/json'},
    body:JSON.stringify({code}),signal:timeout,redirect:'error',
  });
  if(browserTool&&executablePath){
    assert.ok(isAbsolute(browserTool)&&isAbsolute(executablePath));
    const {chromium}=createRequire(join(browserTool,'proof.cjs'))('playwright-core');
    const browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,
      timeout:12000,args:['--no-proxy-server','--disable-background-networking']});
    try{
      const context=await browser.newContext({serviceWorkers:'block'});
      await context.route('**/*',(route:{request():{url():string};continue():Promise<void>;abort():Promise<void>})=>
        new URL(route.request().url()).origin===url.origin?route.continue():route.abort());
      const page=await context.newPage();
      page.setDefaultTimeout(6500);
      await page.goto(chat);
      await page.getByText('临时验收已连接。测试消息已填好，点「交给 Agent」，再批准执行。',{exact:true}).waitFor();
      assert.equal(page.url(),url.origin+'/chat');
      assert.match(await page.locator('#chat-message').inputValue(),/Rundo 本机验收通过/);
      assert.equal(await page.locator('#chat-connect').isVisible(),false);
      await assert.rejects(readFile(log),{code:'ENOENT'});
      await page.getByRole('button',{name:'交给 Agent'}).click();
      await page.getByRole('button',{name:'批准执行'}).waitFor();
      await assert.rejects(readFile(log),{code:'ENOENT'});
      await page.getByRole('button',{name:'批准执行'}).click();
      await page.getByText('任务已完成。',{exact:true}).first().waitFor();
      await page.getByRole('button',{name:'查看 Agent 回复'}).click();
      await page.getByText('fixture authenticated output',{exact:true}).waitFor();
      const replay=await context.newPage();
      await replay.goto(chat);
      await replay.getByText('验收链接已使用或过期。请停止并重新运行 npm run try:codex。',{exact:true}).waitFor();
      assert.equal(replay.url(),url.origin+'/chat');
    }finally{await browser.close();}
  }else{
    const unlocked=await redeem();
    assert.equal(unlocked.status,200);
    assert.equal(unlocked.headers.get('cache-control'),'no-store');
    const {token}=await unlocked.json() as {token:string};
    assert.match(token,/^[a-f0-9]{64}$/);assert.ok(!String(line).includes(token));
    const request=(path:string,body?:object)=>fetch(url.origin+path,{method:body?'POST':'GET',
      headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},signal:timeout,
      body:body?JSON.stringify(body):undefined,redirect:'error'});
    const received=await request('/v1/runtime/tasks',{messageId:crypto.randomUUID(),text:'synthetic acceptance only'});
    assert.equal(received.status,201);
    const {task}=await received.json() as {task:{id:string;approval:{id:string;state:string;actionDigest:string}}};
    assert.equal(task.approval.state,'pending');
    await assert.rejects(readFile(log),{code:'ENOENT'});
    const path='/v1/runtime/tasks/'+task.id;
    assert.equal((await request(path+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'})).status,200);
    for(;;){
      const {task:{state}}=await (await request(path)).json() as {task:{state:string}};
      if(state==='succeeded')break;
      assert.ok(['queued','submitting','running'].includes(state));
      await delay(50,undefined,{signal:timeout});
    }
    assert.equal((await redeem()).status,409);
  }
  assert.deepEqual((await readFile(log,'utf8')).trim().split('\n'),['initialize','auth/status','session/new','session/prompt']);
  child.kill('SIGTERM');
  assert.deepEqual(await closed,[0,null]);stopped=true;
  assert.deepEqual(await readdir(scratch),[]);
  assert.deepEqual(await readdir(preserved),['server.json']);
  console.log(browserTool?'Chromium: temporary Codex acceptance link, prefill, explicit approval, simulated ACP output, replay rejection and cleanup passed.':
    'Temporary Codex acceptance: loopback, one-time link, explicit approval, simulated ACP, and isolated cleanup passed.');
}finally{
  if(child&&!stopped){child.kill('SIGTERM');await closed?.catch(()=>undefined);}
  await rm(root,{recursive:true,force:true});
}
