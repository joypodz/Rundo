import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {cp,lstat,mkdir,mkdtemp,readFile,readdir,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {terminal} from '../tests/helpers/terminal.mjs';

const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath}=process.env;
assert.ok(tool&&executablePath,'Set RUNDO_BROWSER_TOOL and RUNDO_BROWSER_EXECUTABLE for the development browser proof.');
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-dev-proof-')));
const source=fileURLToPath(new URL('../',import.meta.url));
const home=join(root,'home'),repo=join(root,'repo'),state=join(home,'.rundo');
const viaNpm=process.argv.includes('--npm');
const https=process.argv.includes('--codex-https');
const env={HOME:home,TMPDIR:root,LANG:'C.UTF-8',PATH:join(root,'bin')+':'+process.env.PATH,
  npm_config_offline:'true',npm_config_cache:process.env.npm_config_cache,pnpm_config_offline:'true',
  pnpm_config_store_dir:process.env.pnpm_config_store_dir,pnpm_config_cache_dir:process.env.pnpm_config_cache_dir};
const link=/http:\/\/127\.0\.0\.1:\d+\/chat#rundo-dev=[a-f0-9]{48}/;
let session,browser;
try{
  // Edit only a fresh source copy. Its first command installs the locked workspace
  // offline from a warm store, without reusing any compiled output or node_modules.
  await mkdir(state,{recursive:true,mode:0o700});await mkdir(repo);
  await writeFile(join(state,'server.json'),'broken registration, do not open');
  const copy=path=>cp(join(source,path),join(repo,path),{recursive:true});
  for(const file of ['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','tsconfig.json','tsconfig.base.json',
    'tests/helpers/acp-dev-peer.ts','packages/agent-drivers/test/fake-agent-driver.ts'])await copy(file);
  for(const file of await readdir(join(source,'scripts')))if(/^dev(?:-|\.mjs)/.test(file))await copy('scripts/'+file);
  for(const base of ['apps','packages'])for(const pkg of await readdir(join(source,base),{withFileTypes:true})){
    if(!pkg.isDirectory())continue;
    const prefix=base+'/'+pkg.name+'/';
    await copy(prefix+'package.json');
    if(await lstat(join(source,prefix,'src')).catch(()=>undefined))await copy(prefix+'src');
  }
  session=terminal(viaNpm?['npm','run','dev:setup','--','--no-open']:['pnpm','dev:setup','--no-open'],repo,env);
  const url=new URL(await session.wait(link,90000));
  await session.wait(/临时预览/);
  assert.equal((await fetch(url.origin+'/assets/dev-changes')).status,403);
  browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,timeout:12000,
    args:['--disable-background-networking','--no-proxy-server']});
  const context=await browser.newContext({serviceWorkers:'block'});
  await context.route('**/*',route=>new URL(route.request().url()).origin===url.origin?route.continue():route.abort());
  const page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.name));
  page.setDefaultTimeout(12000);
  await page.goto(url.href);await page.locator('#chat-message').waitFor();
  await page.getByText('已连接 Fake。此模式不调用真实 Agent 或供应商。',{exact:true}).waitFor();
  assert.equal(page.url(),url.origin+'/chat');
  const script=join(repo,'apps/web/src/chat/shell.ts'),css=join(repo,'apps/web/src/chat/styles.ts');
  const shell=await readFile(script,'utf8'),style=await readFile(css,'utf8');
  await writeFile(script,shell.replace('<title>Rundo 聊天','<title>Preview ready'));
  await session.wait(/已更新 Web 界面/);
  await page.waitForFunction(()=>document.title==='Preview ready');await page.locator('#chat-message').waitFor();
  await page.locator('#chat-message').fill('unsent fixture');
  await writeFile(css,style.replace(':root{',':root{--preview-verified:1;'));
  await session.wait(/已更新 Web 样式/);
  await page.waitForFunction(()=>getComputedStyle(document.documentElement).getPropertyValue('--preview-verified')==='1');
  assert.equal(await page.locator('#chat-message').inputValue(),'unsent fixture');
  await writeFile(script,'export const broken = ;');
  await session.wait(/Web 编译失败/);
  assert.equal((await (await fetch(url.origin+'/chat')).text()).includes('Preview ready'),true);
  await writeFile(script,shell);
  await session.wait(/已更新 Web 界面/);
  const refresh=page.getByRole('button',{name:'界面已更新，保存草稿后点此刷新'});
  await refresh.waitFor();
  assert.equal(await page.locator('#chat-message').inputValue(),'unsent fixture');
  await page.locator('#chat-activity').click();
  await page.getByText('暂时不用处理',{exact:true}).waitFor();
  assert.equal(await page.locator('#chat-activity-rows .item').count(),0);
  await page.locator('#chat-feed [data-close]').click();
  assert.equal(await page.locator('#chat-message').inputValue(),'unsent fixture');
  assert.equal(await page.locator('#chat-send').evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight),true);
  await page.locator('#chat-message').fill('');await refresh.click();
  await page.waitForFunction(()=>document.title==='Rundo 聊天');
  await page.locator('#chat-message').waitFor();
  assert.equal(await page.locator('#chat-connect').isVisible(),false);
  assert.deepEqual(errors,[]);
  await session.close();session=undefined;
  session=terminal(viaNpm?['npm','run','dev','--','--inspect','--no-open']:['pnpm','dev','--inspect','--no-open'],repo,env);
  await session.wait(/Debugger listening on ws:\/\/127\.0\.0\.1:\d+/);
  await session.wait(link);
  session.write('a');await session.wait(/调试端口打开时仅支持临时预览/);
  await session.close();session=undefined;
  // Exercise the actual CLI discovery and project bridge. Only the far-side
  // app-server is synthetic and it accepts exactly one known prompt.
  const bin=join(root,'bin'),native=join(bin,'peer.mjs'),log=join(root,'methods');
  await mkdir(bin,{mode:0o700});
  const peer=new URL('../tests/helpers/native-codex-app-server.mjs',import.meta.url).href;
  await writeFile(native,'#!/usr/bin/env node\nimport {syntheticAppServer} from '+JSON.stringify(peer)+';\nawait syntheticAppServer('+JSON.stringify(log)+',undefined,undefined,'+https+');\n',{mode:0o700});
  await symlink(native,join(bin,'codex'));
  const options=['--no-open',...(https?['--codex-https']:[])];
  session=terminal(viaNpm?['npm','run','dev:codex','--',...options]:['pnpm','dev:codex',...options],repo,env);
  const codex=new URL(await session.wait(link));
  await session.wait(/CODEX_PATH/);
  const local=await browser.newContext({serviceWorkers:'block'});
  await local.route('**/*',route=>new URL(route.request().url()).origin===codex.origin?route.continue():route.abort());
  const chat=await local.newPage();chat.setDefaultTimeout(12000);
  await chat.goto(codex.href);
  await chat.getByText('临时验收已连接。测试消息已填好，发送后再批准执行。',{exact:true}).waitFor();
  assert.equal(await chat.locator('#chat-executor-name').textContent(),https?'Codex (OpenAI HTTPS)':'Codex');
  const mode=chat.locator('#chat-mode'),direct=chat.locator('#chat-approve-on-send');
  await mode.click();assert.equal(await direct.isDisabled(),true);
  await chat.keyboard.press('Escape');
  await chat.locator('#chat-message').fill('Only a synthetic check');
  await chat.locator('#chat-message').press('Enter');
  const approve=chat.getByRole('button',{name:'批准执行'});
  await approve.waitFor();
  await assert.rejects(lstat(log),{code:'ENOENT'});
  await approve.click();
  await chat.getByText('Rundo bridge confirmed',{exact:true}).waitFor();
  await chat.getByText('执行已完成。',{exact:true}).first().waitFor();
  await mode.click();assert.equal(await direct.isEnabled(),true);
  await direct.click();assert.match(await mode.textContent(),/帮我审批/);
  assert.equal(await chat.locator('#chat-acceptance').isVisible(),false);
  const calls=(await readFile(log,'utf8')).trim().split('\n');
  assert.equal(calls.filter(m=>m==='turn/start').length,1);
  await session.close();session=undefined;
  assert.equal(await readFile(join(state,'server.json'),'utf8'),'broken registration, do not open');
  assert.deepEqual(await readdir(state),['server.json']);
  assert.equal((await readdir(root)).some(n=>/^rundo-dev-\w{6}$/.test(n)),false);
  console.log(JSON.stringify({viaNpm,https,coldSetup:true,offline:true,devCodex:true,syntheticNative:true,startedTurns:1,defaultsIsolated:true,css:true,reload:true,
    preservedDraft:true,invalidEditRecovered:true,sameTab:true,loopbackInspector:true,cleanup:true}));
}finally{
  await browser?.close();
  await session?.close('\u0003').catch(()=>{});
  await rm(root,{recursive:true,force:true});
}
