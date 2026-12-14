import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {appendFile,lstat,mkdir,mkdtemp,readFile,readdir,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {runtimeAssets} from '../apps/server/src/gateway/assets-routes.ts';
import {terminal} from '../tests/helpers/terminal.mjs';

const run=promisify(execFile),bundle=fileURLToPath(new URL('../dist/npm/rundo-cli-0.1.0-preview.1.tgz',import.meta.url));
const peer=new URL('../tests/helpers/native-codex-app-server.mjs',import.meta.url).href;
const browserTool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
assert.equal(Boolean(browserTool),Boolean(executablePath));
// The macOS Unix socket path limit also counts the verifier's nested TMPDIR.
const base=await realpath(tmpdir());
const root=await mkdtemp(join(Buffer.byteLength(base)>46?await realpath('/tmp'):base,'ri-'));
const cwd=join(root,'empty'),home=join(root,'h'),bin=join(root,'bin'),install=join(root,'npm');
const marker=join(root,'calls'),native=join(bin,'peer.mjs'),profile=join(home,'.rundo'),file=join(profile,'server.json');
const env={HOME:home,LANG:'C.UTF-8',TMPDIR:root,PATH:[bin,join(install,'bin'),dirname(process.execPath),'/usr/bin','/bin'].join(':')};
const cli=(...args)=>run('rundo',args,{cwd,env,timeout:10000});
const methods=async()=>((await readFile(marker,'utf8').catch(()=>''))).split('\n').filter(Boolean);
let session,browser;
const urlPattern=/http:\/\/127\.0\.0\.1:\d+\/chat#rundo-open=[a-f0-9]{48}/;
function launch(...args){
  return session=terminal(['rundo',...args],cwd,env);
}
async function finish(input){
  const current=session;session=undefined;
  await current.close(input);
}
async function body(url,path,options={}){
  const response=await fetch(url.origin+path,{...options,signal:AbortSignal.timeout(7000),redirect:'error'});
  return response;
}
function redeem(url,site='same-origin'){
  return body(url,'/v1/runtime/browser/connect',{method:'POST',
    headers:{origin:url.origin,'sec-fetch-site':site,'content-type':'application/json'},
    body:JSON.stringify({code:url.hash.split('=')[1]})});
}
const headers=token=>({'sec-fetch-site':'same-origin','content-type':'application/json',authorization:'Bearer rundo-owner-'+token});
async function connect(url){
  const res=await redeem(url);
  assert.equal(res.status,200);
  const {token,sample,fake}=await res.json();
  assert.equal(sample,false);assert.equal(fake,false);
  assert.equal(token===(await readFile(join(profile,'local.token'),'utf8')).trim(),false);
  assert.equal((await redeem(url)).status,409);
  return token;
}
async function submit(url,token,before=[]){
  const request=async(path='',data)=>body(url,'/v1/runtime/tasks'+path,{method:data?'POST':'GET',headers:headers(token),
    ...(data?{body:JSON.stringify(data)}:{})});
  const submitted=await request('',{messageId:randomUUID(),text:'Only a synthetic check'});
  assert.equal(submitted.status,201);
  const {task}=await submitted.json();
  assert.equal(task.approval.state,'pending');
  assert.deepEqual(await methods(),before);
  const path='/'+task.id;
  assert.equal((await request(path+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'})).status,200);
  for(let i=0;i<140;i++){
    const {task}=await (await request(path)).json();
    if(task.state==='succeeded')return;
    assert.ok(['queued','running','submitting'].includes(task.state));
    await delay(70);
  }
  throw Error('No terminal receipt');
}
async function inBrowser(url){
  const {chromium}=createRequire(join(browserTool,'proof.cjs'))('playwright-core');
  browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,timeout:12000,
    args:['--no-proxy-server','--disable-background-networking']});
  const context=await browser.newContext({serviceWorkers:'block'});
  await context.route('**/*',route=>new URL(route.request().url()).origin===url.origin?route.continue():route.abort());
  const page=await context.newPage(),errors=[];
  page.setDefaultTimeout(12000);
  page.on('pageerror',e=>errors.push(e.name));
  await page.goto(url.href);
  await page.locator('#chat-message').waitFor();
  assert.equal(page.url(),url.origin+'/chat');
  assert.equal(await page.locator('#chat-message').inputValue(),'');
  assert.equal((await redeem(url)).status,409);
  const mode=page.locator('#chat-mode');
  assert.equal(await page.locator('#chat-executor-name').textContent(),'Codex');
  await mode.click();
  assert.equal(await page.locator('#chat-approve-on-send').isEnabled(),true);
  await page.keyboard.press('Escape');
  assert.match(await mode.textContent(),/请求审批/);
  await page.locator('#chat-message').fill('Only a synthetic check');
  await page.locator('#chat-message').press('Enter');
  const approve=page.getByRole('button',{name:'批准执行'});
  await approve.waitFor();
  assert.deepEqual(await methods(),[]);
  await approve.click();
  await page.getByText('执行已完成。',{exact:true}).first().waitFor();
  await page.getByText('Rundo bridge confirmed',{exact:true}).waitFor();
  await mode.click();await page.locator('#chat-approve-on-send').click();
  assert.match(await mode.textContent(),/帮我审批/);
  await page.reload();await page.locator('#chat-message').waitFor();
  assert.match(await mode.textContent(),/帮我审批/);
  assert.match(await mode.getAttribute('title'),/启动前确认/);
  assert.equal(await page.locator('#chat-connect').isVisible(),false);
  assert.equal(await page.locator('#chat-message').inputValue(),'');
  assert.deepEqual(errors,[]);
  await browser.close();browser=undefined;
}
try{
  await Promise.all([cwd,home,bin].map(dir=>mkdir(dir,{mode:0o700})));
  await writeFile(native,'#!/usr/bin/env node\nimport {syntheticAppServer} from '+JSON.stringify(peer)+';\nawait syntheticAppServer('+JSON.stringify(marker)+',undefined,undefined,!!process.env.CODEX_CONFIG);\n',{mode:0o700});
  await symlink(native,join(bin,'codex'));
  const npmEnv={HOME:home,TMPDIR:root,PATH:process.env.PATH,npm_config_update_notifier:'false'};
  const temporary=await run('npm',['exec','--yes','--offline','--ignore-scripts','--package='+bundle,'--','rundo','--version'],
    {cwd,env:npmEnv,timeout:30000});
  const installStart=performance.now();
  await run('npm',['install','--offline','--global','--prefix',install,'--no-fund','--no-audit','--ignore-scripts',bundle],{cwd,env:npmEnv,timeout:30000});
  const installMs=Math.round(performance.now()-installStart);
  const packageDir=join(install,'lib','node_modules','@rundo','cli');
  const meta=JSON.parse(await readFile(join(packageDir,'package.json'),'utf8'));
  assert.equal(temporary.stdout.trim(),meta.version);
  assert.equal(meta.bin.rundo.replace(/^\.\//,''),'rundo.mjs');
  assert.equal(meta.scripts,undefined);assert.equal(meta.dependencies,undefined);assert.equal(meta.private,true);
  assert.deepEqual((await readdir(packageDir)).sort(),[...meta.files,'README.md','package.json'].sort());
  assert.equal((await cli('--version')).stdout.trim(),meta.version);
  assert.match((await cli()).stdout,/首次引导/);
  assert.match((await cli('setup','--help')).stdout,/--workspace/);
  assert.match((await cli('doctor')).stdout,/尚未登记/);
  assert.equal(JSON.parse((await cli('agent','catalog')).stdout).agents.length,3);
  await assert.rejects(cli('start'),/尚未登记/);
  await assert.rejects(cli('setup'),/交互终端/);
  await launch().wait(/使用以上设置/);await finish('\n');
  await assert.rejects(lstat(profile),{code:'ENOENT'});
  await launch().wait(/使用以上设置/);session.write('y\n');
  const url=new URL(await session.wait(urlPattern));
  const registration=JSON.parse(await readFile(file,'utf8'));
  assert.equal(registration.agent.codexLaunch.native.path,native);
  assert.ok(registration.agent.root.startsWith(join(home,'Rundo-')));
  assert.deepEqual(await readdir(cwd),[]);assert.deepEqual(await readdir(registration.agent.root),[]);
  assert.equal((await lstat(file)).mode&0o777,0o600);
  assert.equal((await lstat(profile)).mode&0o777,0o700);
  assert.equal((await redeem(url,'cross-site')).status,403);
  for(const path of ['/assets/dev-changes','/v1/runtime/dev/connect'])
    assert.equal((await body(url,path,{method:path.startsWith('/v1')?'POST':'GET'})).status,404);
  for(const [path,type,value] of runtimeAssets()){
    const response=await body(url,path);
    assert.equal(response.headers.get('content-type'),type);
    assert.equal(await response.text()===value,true,'Source/installer asset mismatch: '+path);
  }
  if(browserTool)await inBrowser(url);else await submit(url,await connect(url));
  const calls=await methods();
  for(const method of ['initialize','thread/start','thread/name/set','turn/start'])
    assert.equal(calls.filter(name=>name===method).length,1,method);
  assert.ok(calls.indexOf('thread/name/set')<calls.indexOf('turn/start'));
  session.write('l');
  const old=await connect(new URL(await session.wait(urlPattern)));
  const saved=await (await body(url,'/v1/runtime/tasks?view=chat',{headers:headers(old)})).json();
  assert.equal(saved.items.length,1);assert.equal(saved.items[0].state,'succeeded');
  session.write('d');await session.wait(/桌面配对码 \d{4} \d{4} \d{4}/);
  session.write('d');await session.wait(/Rundo 桌面连接已关闭。/);
  await finish();
  assert.match((await cli('doctor')).stdout,/自检通过/);
  const before=await readFile(file,'utf8');
  const tokenBefore=await readFile(join(profile,'local.token'),'utf8');
  const restartStart=performance.now();
  const again=new URL(await launch('--no-open').wait(urlPattern));
  const restartMs=Math.round(performance.now()-restartStart);
  assert.equal((await body(again,'/v1/runtime/tasks',{headers:headers(old)})).status,401);
  const fresh=await connect(again);
  const tasks=await (await body(again,'/v1/runtime/tasks?view=chat',{headers:headers(fresh)})).json();
  assert.deepEqual(tasks.items,saved.items);
  assert.equal(JSON.stringify(tasks).includes('Only a synthetic check'),false);
  const queued=await body(again,'/v1/runtime/tasks',{method:'POST',headers:headers(fresh),
    body:JSON.stringify({messageId:randomUUID(),text:'Never run after the update'})});
  assert.equal(queued.status,201);
  const {task:pending}=await queued.json();assert.equal(pending.approval.state,'pending');
  await finish();
  assert.equal(await readFile(file,'utf8')===before,true);
  await appendFile(native,'\n');
  await assert.rejects(cli('doctor'),/AGENT_PATH/);
  await launch('setup','--refresh').wait(/确认更新/);await finish('y\n');
  assert.match((await cli('doctor')).stdout,/自检通过/);
  assert.equal(await readFile(join(profile,'local.token'),'utf8')===tokenBefore,true);
  assert.equal(JSON.parse(await readFile(file,'utf8')).agent.root,registration.agent.root);
  const updated=new URL(await launch('start','--no-open').wait(urlPattern));
  const current=await connect(updated);
  const stale=await body(updated,'/v1/runtime/tasks/'+pending.id+'/approval',{method:'POST',headers:headers(current),
    body:JSON.stringify({approvalId:pending.approval.id,actionDigest:pending.approval.actionDigest,decision:'approve'})});
  assert.equal(stale.status,409);
  await finish();
  assert.deepEqual(await methods(),calls);
  const registered=await readFile(file,'utf8');
  const https=new URL(await launch('start','--codex-https','--no-open').wait(urlPattern));
  const local=await connect(https);
  const list=await (await body(https,'/v1/runtime/tasks?view=chat',{headers:headers(local)})).json();
  assert.equal(list.sendTarget.label,'Codex (OpenAI HTTPS)');
  assert.equal(list.chatTail,1);
  await submit(https,local,calls);
  await finish();
  assert.equal((await methods()).filter(name=>name==='turn/start').length,2);
  assert.equal(await readFile(file,'utf8')===registered,true);
  await run('npm',['uninstall','--global','--offline','--prefix',install,'--ignore-scripts','--no-audit','--no-fund','@rundo/cli'],
    {cwd,env:npmEnv,timeout:30000});
  await assert.rejects(lstat(join(install,'bin','rundo')),{code:'ENOENT'});
  assert.equal(await readFile(join(profile,'local.token'),'utf8')===tokenBefore,true);
  const sha256=createHash('sha256').update(await readFile(bundle)).digest('hex');
  console.log(JSON.stringify({installed:true,offline:true,npmExec:true,uninstalled:true,staleApprovalRejected:true,installMs,restartMs,version:meta.version,sha256,assets:6,
    installedBrowser:Boolean(browserTool),privateHome:true,isolatedWorkspace:true,realAdapter:true,syntheticNative:true,
    startedTurns:2,temporaryHttps:true,desktopPairing:true,retainedOnRestart:true,staleSessionRejected:true,explicitRefresh:true}));
}catch(error){
  console.error('Synthetic RPC methods',await methods());
  throw error;
}finally{
  await browser?.close();
  if(session)await session.close('\u0003').catch(()=>{});
  await rm(root,{recursive:true,force:true});
}
