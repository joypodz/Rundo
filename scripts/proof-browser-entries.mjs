// Exercise the documented source command and built, registered CLI through one unmodified chat UI.
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createReadStream} from 'node:fs';
import {lstat,mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,isAbsolute,join,relative,sep} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const repo=fileURLToPath(new URL('../',import.meta.url)),bundle=join(repo,'apps/cli/dist/rundo.mjs');
const fixture=new URL('../tests/helpers/acp-browser-receipt-peer.mjs',import.meta.url).href;
const usage='Use --playwright-root /absolute/tools --browser /absolute/chromium --browser-sha256 <trusted-sha256>';
const isBelow=(root,file)=>{const r=relative(root,file);return r!==''&&!isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep);};
const pinnedPlaywright='1.62.0';
async function tooling(args){
  if(args.length!==6||args[0]!=='--playwright-root'||args[2]!=='--browser'||args[4]!=='--browser-sha256'||
    ![args[1],args[3]].every(p=>p&&isAbsolute(p)&&!/[\x00-\x1f\x7f]/.test(p))||!/^[0-9a-f]{64}$/.test(args[5]))throw Error(usage);
  if(process.platform!=='linux'||process.getuid?.()===0)throw Error('Requires a non-root Linux runner with Chromium sandbox support.');
  const [root,bin]=[args[1],args[3]];
  if(await realpath(root)!==root||await realpath(bin)!==bin||!(await lstat(bin)).isFile())throw Error('Expected physical tool paths.');
  const hash=createHash('sha256');
  for await(const block of createReadStream(bin))hash.update(block);
  if(hash.digest('hex')!==args[5])throw Error('Chromium SHA-256 does not match the trusted release input.');
  const req=createRequire(join(root,'proof.cjs')),file=await realpath(req.resolve('playwright-core/package.json'));
  const entry=await realpath(req.resolve('playwright-core'));
  if(!isBelow(root,file)||!isBelow(dirname(file),entry))throw Error('Playwright must be contained in the tools directory.');
  const manifest=JSON.parse(await readFile(file,'utf8'));
  if(manifest.name!=='playwright-core'||manifest.version!==pinnedPlaywright)throw Error('Expected local playwright-core '+pinnedPlaywright);
  return {chromium:req(entry).chromium,bin};
}

async function start(mode,dir,challenge){
  const home=join(dir,'home'),scratch=join(dir,'tmp'),workspace=join(dir,'workspace'),state=join(dir,'registration'),log=join(dir,'wire.jsonl');
  await Promise.all([home,scratch,workspace].map(path=>mkdir(path,{mode:0o700})));
  const env={HOME:home,TMPDIR:scratch,LANG:'C.UTF-8',PATH:''};
  const shim='process.argv.splice(2,Infinity,'+JSON.stringify(log)+','+JSON.stringify(challenge)+');await import('+JSON.stringify(fixture)+');';
  const adapter=join(dir,'adapter.mjs');
  await writeFile(adapter,shim,{flag:'wx',mode:0o600});
  let command,args,token,cwd;
  if(mode==='source'){
    // Run only the synthetic peer; automatic workspace discovery is tested without executing a vendor program.
    // The release verifier already performed a frozen install. A fresh HOME must not
    // cause pnpm 11 to replace that verified node_modules because its default store differs.
    command='pnpm';args=['--silent','dev','--driver=codex','--adapter',adapter];env.PATH=process.env.PATH;env.pnpm_config_verify_deps_before_run='warn';
    env.npm_config_offline='true';cwd=repo;
  }else{
    command=process.execPath;args=[bundle,'up','--web'];env.RUNDO_HOME=state;cwd=workspace;
    await promisify(execFile)(command,[bundle,'init','--web-codex',workspace,adapter],{cwd,env,timeout:8000});
    token=(await readFile(join(state,'local.token'),'utf8')).trim();
  }
  const child=spawn(command,args,{cwd,env,detached:true,stdio:['ignore','pipe','ignore']});
  const closed=once(child,'close');void closed.catch(()=>{});
  const lines=createInterface({input:child.stdout});
  async function stop(){
    const signal=sig=>{try{if(child.pid)process.kill(-child.pid,sig);}catch(e){if(e.code!=='ESRCH')throw e;}};
    try{
      signal('SIGTERM');
      if(await Promise.race([closed.then(()=>true),delay(4000,false,{ref:false})])!==true){
        signal('SIGKILL');await closed;
      }
      // pnpm may exit before its supervisor; wait for cooperative teardown before discarding its temporary home.
      if(mode==='source'){
        const {readdir}=await import('node:fs/promises');
        for(let i=0;i<60;i++){if(!(await readdir(scratch)).some(n=>n.startsWith('rundo-dev-')))return;await delay(50);}
        throw Error('Source supervisor did not clean up');
      }
    }finally{lines.close();}
  }
  const wire=async()=>{try{return (await readFile(log,'utf8')).trim().split('\n').filter(Boolean).map(s=>JSON.parse(s));}
    catch(e){if(e.code==='ENOENT')return [];throw e;}};
  try{
    const [raw]=await Promise.race([once(lines,'line',{signal:AbortSignal.timeout(15_000)}),closed.then(()=>{throw Error('Entry exited before readiness.');})]);
    const ready=JSON.parse(raw);assert.equal(ready.ready,true);
    const pattern=mode==='source'?/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/chat#rundo-dev=[a-f0-9]{48}$/:/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/chat$/;
    if(typeof ready.chat!=='string'||!pattern.test(ready.chat))throw Error('No private loopback chat URL.');
    return {chat:ready.chat,token,wire,stop};
  }catch(e){await stop();throw e;}
}

async function prove(browser,mode,dir){
  const challenge='只回复这条本机验收编号：'+randomUUID(),app=await start(mode,dir,challenge);
  let context,step='browser isolation',denied=false;
  try{
    const origin=new URL(app.chat).origin;
    context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false});
    await context.route('**/*',route=>{
      if(new URL(route.request().url()).origin===origin)return route.continue();
      denied=true;return route.abort();
    });
    await context.routeWebSocket('**/*',socket=>{denied=true;socket.close();});
    const page=await context.newPage();page.setDefaultTimeout(9000);
    let posts=0;
    page.on('request',r=>{if(r.url()===origin+'/v1/runtime/tasks'&&r.method()==='POST')posts++;});
    async function login(){
      if(app.token){await page.locator('#chat-token').fill(app.token);await page.locator('#chat-connect button').click();}
      await page.locator('#chat-message:enabled').waitFor();
      assert.equal(page.url(),origin+'/chat');
    }
    step='connect and remove fragment';
    await page.goto(app.chat);await login();
    step='create and reopen a personal sidebar page';
    const click=label=>page.getByRole('button',{name:label,exact:true}).click();
    await page.locator('#chat-options').click();await page.locator('#chat-manage').click();
    await page.locator('[data-ext="new"]').click();
    await page.getByLabel('快捷操作名称').fill('每日核对');
    await page.getByLabel('草稿内容').fill('请整理下面的记录。');
    await page.getByLabel('也创建扩展页面').check();
    await page.getByLabel('页面说明').fill('保留核对记录');
    await page.getByLabel('个人清单（选填）').fill('核对事项\n核对事项');
    await click('添加快捷操作');
    await page.locator('#chat-ext-status').getByText(/不能重复/).waitFor();
    await page.getByLabel('个人清单（选填）').fill('核对事项\n准备反馈');
    await click('添加快捷操作');
    await click('固定到侧栏');
    await page.getByText('页面已固定到侧栏。',{exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#chat-show-rail').click();await click('打开扩展 · 每日核对');
    await page.getByLabel('核对事项').check();
    await page.getByText('清单已保存。仅供个人记录。',{exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#chat-show-rail').click();await click('打开扩展 · 每日核对');
    await page.getByLabel('核对事项').waitFor();
    assert.ok(await page.getByLabel('核对事项').isChecked());
    await page.keyboard.press('Escape');
    assert.equal(posts,0);assert.deepEqual(await app.wire(),[]);
    // Plain chat, opening the app and reviewing a pending task must never even launch the adapter.
    step='local question';
    await page.locator('#chat-message').fill('现在有几个任务在跑？');
    await page.locator('#chat-send').click();
    await page.getByText('只回答问题，未提交任务。',{exact:true}).waitFor();
    assert.equal(posts,0);assert.deepEqual(await app.wire(),[]);
    step='explicit delegation';
    await page.locator('#chat-message').fill(challenge);
    const [created]=await Promise.all([
      page.waitForResponse(r=>r.url()===origin+'/v1/runtime/tasks'&&r.request().method()==='POST'),
      page.locator('#chat-send').click(),
    ]);
    assert.equal(created.status(),201);const {task}=await created.json();
    assert.match(task.id,/^[a-f0-9-]{36}$/);assert.equal(task.approval.state,'pending');
    const approve=page.getByRole('button',{name:'批准执行',exact:true});
    await approve.waitFor();assert.deepEqual(await app.wire(),[]);
    step='approve, attributable output';
    await approve.click();await page.getByText('执行已完成。',{exact:true}).first().waitFor();
    const receipt='回执：'+challenge;
    async function showReceipt(){
      await page.getByRole('button',{name:'查看 Agent 回复',exact:true}).click();
      await page.getByText(receipt,{exact:true}).waitFor();
    }
    // This tab submitted the request itself. A reopened historical record still requires a click.
    await page.getByText(receipt,{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'查看 Agent 回复',exact:true}).count(),0);
    const finished=await app.wire();
    assert.equal(finished.filter(e=>e.event==='spawn').length,1);
    assert.equal(finished.filter(e=>e.event==='session/new').length,1);
    assert.deepEqual(finished.filter(e=>e.event==='session/prompt'),[{event:'session/prompt',key:task.id+':start',text:challenge}]);
    step='reload and reopen the recorded output without resubmission';
    await page.reload();await login();
    await page.locator('#chat-activity').click();
    const recent=page.locator('#chat-activity-rows button.item');await recent.first().waitFor();assert.equal(await recent.count(),1);await recent.click();
    await showReceipt();
    assert.equal(await page.locator('#chat-activity-rows button.item').count(),1);
    assert.equal(posts,1);assert.deepEqual(await app.wire(),finished);
    assert.equal(denied,false);
    console.log(mode+': local chat → explicit delegation → approval → one correlated ACP receipt; reload did not resend.');
  }catch{throw Error(mode+' browser gate failed at: '+step+' (URLs, credentials and raw browser logs suppressed).');}
  finally{try{await context?.close();}finally{await app.stop();}}
}
async function main(){
  const args=process.argv.slice(2);if(args.length===1&&args[0]==='--help'){console.log(usage);return;}
  const {chromium,bin}=await tooling(args);
  const version=await exerciseEntries(chromium,bin);
  console.log('PASS: sandbox Chromium '+version+', Playwright '+pinnedPlaywright+', both entries; no real account.');
}
// The developer smoke test reuses the exact assertions. Only main() can emit a
// release result, after verifying the platform, sandbox and pinned tool digest.
export async function exerciseEntries(chromium,bin){
  const dir=await realpath(await mkdtemp(join(tmpdir(),'rundo-browser-entries-')));
  let browser,signal;
  const onSignal=()=>{signal=true;void browser?.close().catch(()=>{});};
  process.once('SIGTERM',onSignal);process.once('SIGINT',onSignal);
  try{
    const env={HOME:dir,TMPDIR:dir,XDG_CONFIG_HOME:dir,XDG_CACHE_HOME:dir,PATH:'/usr/bin:/bin'};
    try{browser=await chromium.launch({executablePath:bin,chromiumSandbox:true,headless:true,env,timeout:12000,
      args:['--no-proxy-server','--disable-background-networking','--disable-sync','--no-first-run']});}
    catch{throw Error('Pinned Chromium could not launch with its sandbox enabled.');}
    for(const mode of ['source','built']){
      if(signal)throw Error('Browser proof interrupted.');
      const sub=join(dir,mode);await mkdir(sub,{mode:0o700});await prove(browser,mode,sub);
    }
    return browser.version();
  }finally{
    process.off('SIGTERM',onSignal);process.off('SIGINT',onSignal);
    try{await browser?.close();}finally{await rm(dir,{recursive:true,force:true});}
  }
}
if(import.meta.main)main().catch(e=>{console.error(e.message);process.exitCode=1;});
