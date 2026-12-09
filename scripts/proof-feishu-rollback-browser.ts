import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {isAbsolute,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createRuntimeApp} from '../apps/server/src/runtime/app.ts';
import {listenRuntimeLoopback} from '../apps/server/src/runtime/loopback.ts';
import {SqliteRuntimeLedger} from '../packages/db/src/runtime/ledger.ts';
import {sqliteStatusDelivery} from '../packages/db/src/runtime/status-delivery.ts';

const tool=process.env.RUNDO_BROWSER_TOOL,executablePath=process.env.RUNDO_BROWSER_EXECUTABLE;
assert.ok(tool&&isAbsolute(tool)&&executablePath&&isAbsolute(executablePath),'Set absolute paths for the isolated browser test tools');
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
const owner={tenant:'fixture',actor:'owner'},ownerToken='91'.repeat(32);
const feishu={installation:'proof',app:'cli_fixture',tenant:'tenant_fixture',threadRollback:true,
  user:'ou_owner',bot:'ou_bot',chat:'oc_fixture',encryptKey:'fixture-encrypt-key',verificationToken:'fixture-verify-key',
  statusToken:'fixture-status-not-real',statusCardUrl:'https://rundo.example.test/'};
const db=new DatabaseSync(':memory:');
let previews=0,applies=0;
const runtime=createRuntimeApp({db,owner,ownerToken,driverId:'local-acp',feishu,
  rollback(_actor,id,confirmation){
    if(confirmation!==undefined)applies++;else previews++;
    return {taskId:id,status:'preview',files:['tracked.txt'],confirmation:'a'.repeat(64)};
  },hooks:{async bind(){return undefined;},onText(){}}});
const listener=await listenRuntimeLoopback(runtime);
let browser;
try{
  const ledger=new SqliteRuntimeLedger(db),delivery=sqliteStatusDelivery(db);
  const {task}=ledger.receive(owner,{channel:'feishu',installation:'feishu-live-proof',thread:'oc_fixture:om_proof',
    messageId:'fixture',text:'synthetic Feishu task'},'local-acp');
  const gate=task.approval!;
  ledger.decideApproval(owner,task.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
  ledger.begin(owner,task.id);ledger.attach(owner,task.id,'fixture-run');
  ledger.finish(owner,task.id,'fixture-run',{state:'succeeded',summary:'synthetic local outcome'});
  assert.ok(await delivery.reserveRollback(owner,ledger.get(owner,task.id)!));
  await delivery.settle(owner,task.id,'sent','rollback');
  browser=await chromium.launch({executablePath,chromiumSandbox:true,headless:true,timeout:12000,
    args:['--no-proxy-server','--disable-background-networking']});
  const context=await browser.newContext({serviceWorkers:'block'});
  await context.route('**/*',(route:{request():{url():string};continue():Promise<void>;abort():Promise<void>})=>
    new URL(route.request().url()).origin===listener.url?route.continue():route.abort());
  const page=await context.newPage();
  page.setDefaultTimeout(7000);
  await page.goto(listener.url+'/#rundo-task='+task.id);
  assert.equal(await page.getByRole('button',{name:'预览回滚'}).count(),0);
  await page.locator('#token').fill(ownerToken);
  await page.locator('#connect button').click();
  await page.getByRole('button',{name:'预览回滚'}).waitFor();
  assert.equal(previews,0);
  await page.getByRole('button',{name:'预览回滚'}).click();
  await page.getByText('tracked.txt',{exact:true}).waitFor();
  assert.equal(previews,1);assert.equal(applies,0);
  console.log('Chromium: a Feishu task link selected only the authenticated task; preview still required a click.');
}finally{await browser?.close();await listener.close();db.close();}
