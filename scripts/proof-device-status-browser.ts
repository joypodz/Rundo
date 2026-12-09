import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {isAbsolute,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createRuntimeApp} from '../apps/server/src/runtime-app.ts';
import {listenRuntimeLoopback} from '../apps/server/src/runtime-loopback.ts';
import {SqliteTunnelStore} from '../packages/db/src/tunnel-store.ts';

// The browser and its automation dependency are deliberately provisioned outside the product.
const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
assert.ok(tool&&isAbsolute(tool)&&executablePath&&isAbsolute(executablePath),'Set absolute paths for the isolated browser test tools');
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
const owner={tenant:'fixture',actor:'owner'},ownerToken='bc'.repeat(32);
const db=new DatabaseSync(':memory:'),tunnel=new SqliteTunnelStore(db);
const runtime=createRuntimeApp({db,owner,ownerToken,driverId:'local-acp',tunnel,hooks:{async bind(){return undefined;},onText(){}}});
const server=await listenRuntimeLoopback(runtime);
let browser;
try{
  const send=(path:string,body:object)=>fetch(server.url+path,{method:'POST',
    headers:{authorization:'Bearer rundo-owner-'+ownerToken,'content-type':'application/json'},body:JSON.stringify(body)});
  const ep='/v1/runtime/devices/leases';
  const {nodeId,leaseId}=await (await send(ep,{nodeId:'synthetic-device'})).json() as {nodeId:string;leaseId:string};
  const scope={nodeId,leaseId};
  browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,timeout:12000,
    args:['--no-proxy-server','--disable-background-networking']});
  const context=await browser.newContext({serviceWorkers:'block'});
  await context.route('**/*',(route:{request():{url():string};continue():Promise<void>;abort():Promise<void>})=>
    new URL(route.request().url()).origin===server.url?route.continue():route.abort());
  const page=await context.newPage();
  page.setDefaultTimeout(7000);
  await page.goto(server.url+'/runtime/');
  await page.locator('#token').fill(ownerToken);
  await page.locator('#connect button').click();
  await page.locator('#prompt').fill('synthetic private input');
  const created=page.waitForResponse((r:{url():string;status():number})=>r.url().endsWith('/v1/runtime/tasks')&&r.status()===201);
  await page.locator('#submit-button').click();
  const {task}=await (await created).json() as {task:{id:string}};
  await page.locator('#prompt-review-text').getByText('synthetic private input').waitFor();
  assert.equal((await send(ep+'/commands',{...scope,taskId:task.id,requestId:randomUUID(),kind:'TASK_DISPATCH'})).status,200);
  assert.equal(tunnel.accept(scope,[{seq:1,kind:'accepted',taskId:task.id}]),1);
  await page.locator('#preferences-open').click();
  const details=page.locator('#settings-connections');
  if(await details.getAttribute('open')===null)await details.locator('summary').click();
  const read=page.getByRole('button',{name:'查看 synthetic-device 的当前任务状态'});
  const ready=page.getByRole('button',{name:'核对 synthetic-device 的任务绑定'});
  const report=page.locator('#device-task-feedback');
  await ready.click();
  await report.getByText('曾连接不等于可执行',{exact:false}).waitFor();
  const challenge='c9'.repeat(16);
  assert.equal(tunnel.issueReadiness(scope,challenge),true);
  assert.equal(tunnel.attestReadiness(scope,challenge,[task.id]),true);
  await ready.click();
  await report.getByText('本机绑定就绪；没有发送执行命令',{exact:false}).waitFor();
  await read.click();
  await report.getByText('命令回执 已接单；最后报告 未知',{exact:false}).waitFor();
  assert.equal(tunnel.accept(scope,[{seq:2,kind:'running',taskId:task.id}]),2);
  await read.click();
  await report.getByText('命令回执 已接单；最后报告 执行中',{exact:false}).waitFor();
  assert.equal(tunnel.accept(scope,[{seq:3,kind:'succeeded',taskId:task.id}]),3);
  await read.click();
  await report.getByText('命令回执 已接单；最后报告 成功',{exact:false}).waitFor();
  assert.doesNotMatch((await report.textContent())??'',/synthetic private input/);
  assert.equal((await send(ep+'/revoke',scope)).status,200);
  await read.click();
  await report.getByText('未能读取当前任务',{exact:false}).waitFor();
  console.log('Cloud Chromium: readiness, receipt and execution state were separate; revoked status cleared.');
}finally{await browser?.close();await server.close();db.close();}
