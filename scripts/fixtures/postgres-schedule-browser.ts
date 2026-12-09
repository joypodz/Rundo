import assert from 'node:assert/strict';
import {constants} from 'node:fs';
import {access,lstat,mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join,relative,sep} from 'node:path';

type Locator={click():Promise<void>;fill(text:string):Promise<void>};
type Page={
  locator(selector:string):Locator;
  goto(url:string):Promise<{ok():boolean}|null>;
  waitForFunction(fn:()=>boolean):Promise<unknown>;
  setDefaultTimeout(ms:number):void;
  evaluate<R>(action:()=>R):Promise<R>;
};
type Browser={version():string;close():Promise<void>;newContext(options:object):Promise<{
  route(pattern:string,fn:(route:{request():{url():string;method():string};continue():Promise<void>;abort():Promise<void>})=>Promise<void>):Promise<void>;
  newPage():Promise<Page>;
}>};
type Playwright={chromium:{launch(settings:object):Promise<Browser>}};

export async function provePostgresScheduleBrowser(origin:string,token:string,binary:string,tools:string,stage:(name:string)=>void){
  stage('核对隔离 Chromium 依赖');
  assert.match(origin,/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/);
  assert.match(token,/^[a-f0-9]{64}$/);
  assert.ok(process.platform==='linux'&&process.getuid?.()!==0);
  assert.equal(await realpath(binary),binary);
  assert.equal(await realpath(tools),tools);
  assert.ok((await lstat(binary)).isFile()&&(await lstat(tools)).isDirectory());
  await access(binary,constants.X_OK);
  const require=createRequire(join(tools,'rundo-pg-snapshot-browser.cjs'));
  const manifest=await realpath(require.resolve('playwright-core/package.json'));
  const entry=await realpath(require.resolve('playwright-core'));
  for(const file of [manifest,entry]){
    const rel=relative(tools,file);
    assert.ok(rel&&!rel.startsWith('..'+sep)&&rel!=='..');
  }
  const meta=JSON.parse(await readFile(manifest,'utf8')) as {name:string;version:string};
  assert.deepEqual({name:meta.name,version:meta.version},{name:'playwright-core',version:'1.62.0'});
  const playwright=require(entry) as Playwright,dir=await mkdtemp(join(tmpdir(),'rundo-pg-schedule-browser-'));
  let browser:Browser|undefined;
  try{
    const env={PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir,XDG_CONFIG_HOME:dir,XDG_CACHE_HOME:dir};
    stage('启动 Chromium 沙箱');
    browser=await playwright.chromium.launch({executablePath:binary,headless:true,chromiumSandbox:true,timeout:12000,env,
      args:['--no-proxy-server','--disable-background-networking','--disable-sync','--no-first-run']});
    const context=await browser.newContext({viewport:{width:1280,height:860},serviceWorkers:'block',acceptDownloads:false});
    let unexpected=false,reads=0;
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin||route.request().method()!=='GET'){unexpected=true;return route.abort();}
      if(url.pathname==='/v1/mock/schedule-snapshots')reads++;
      return route.continue();
    });
    const page=await context.newPage();
    page.setDefaultTimeout(5500);
    stage('读取 PostgreSQL 构建版 Web');
    assert.equal((await page.goto(origin+'/__test/workspace'))?.ok(),true);
    await page.waitForFunction(()=>Boolean(document.querySelector('main.rundo-web-built')));
    stage('填写预览令牌');
    await page.locator('#web-token').fill(token);
    stage('激活预览');
    await page.locator('#unlock-form button:not(#lock)').click();
    stage('点击只读快照入口');
    await page.locator('#schedule-list').click();
    stage('等待 PostgreSQL 快照投影显示');
    try{await page.waitForFunction(()=>{
      const panel=document.querySelector<HTMLElement>('#schedule-snapshot-panel');
      const list=document.querySelector('#schedule-snapshot-items');
      return Boolean(panel&&!panel.hidden&&list?.textContent?.includes('快照已过期')&&
        !list?.querySelector('button')&&document.querySelector<HTMLElement>('#schedule-form')?.hidden);
    });}catch(error){
      const state=await page.evaluate(()=>{
        const status=document.querySelector('#web-status')?.textContent??'';
        return {seen:document.querySelector<HTMLElement>('#schedule-snapshot-panel')?.hidden===false,
          disabled:document.querySelector<HTMLButtonElement>('#schedule-list')?.disabled===true,
          unsupported:status.includes('未启用'),failed:status.includes('没有取得确认')};
      }).catch(()=>undefined);
      stage('快照投影未显示（请求:'+reads+'，投影:'+Boolean(state?.seen)+'，禁用:'+Boolean(state?.disabled)+
        '，未开启:'+Boolean(state?.unsupported)+'，读取失败:'+Boolean(state?.failed)+'）');
      throw error;
    }
    stage('锁定与清空');
    await page.locator('#lock').click();
    await page.waitForFunction(()=>document.querySelector<HTMLElement>('#schedule-snapshot-panel')?.hidden===true&&
      document.querySelector('#schedule-snapshot-items')?.textContent==='');
    stage('检查只发出一次读取且无其他动作');
    assert.equal(reads,1);
    assert.equal(unexpected,false);
    const version=browser.version();
    assert.match(version,/^\d+(?:\.\d+){1,4}$/);
    return version;
  }finally{await browser?.close().catch(()=>{});await rm(dir,{recursive:true,force:true});}
}
