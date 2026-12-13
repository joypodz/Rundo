// The native OS browser launch is the only substituted boundary. The
// installed MCP bundle, socket, development grant, HTTP app, browser, SQLite
// store and separately launched synthetic ACP peer all participate.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,realpath,mkdir,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {startup} from './helpers/client.mjs';
import {pairRuntimeView} from '../../../apps/server/src/terminal/desktop.ts';
import {directoryLab} from '../../../tests/helpers/runtime-proof/directory.ts';
import {listenRuntimeLoopback} from '../../../apps/server/src/runtime/loopback.ts';
const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath,RUNDO_BROWSER_PROOFS:output}=process.env;
if(!tool||!executablePath)throw Error('Set RUNDO_BROWSER_TOOL and RUNDO_BROWSER_EXECUTABLE.');
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
const home=await realpath(await mkdtemp('/tmp/rundo-view-'));
let mcp,browser,lab,session,listener,link,phase='start';
try{
  mcp=await startup(home,process.env.RUNDO_PLUGIN_PROOF_ROOT);
  const view=randomUUID().replaceAll('-','');
  const draft='核对本周安排，先列出待确定的事项。',edited='整理本周要核对的里程碑。';
  assert.deepEqual(await mcp.call('open',{view,draft}),{ok:false});
  lab=await directoryLab();
  const peer=fileURLToPath(new URL('../../../tests/helpers/runtime-proof/hold-peer.mjs',import.meta.url));
  session=await lab.start({...lab.config,agent:{...lab.config.agent,args:[peer,lab.dir]}});
  const prompts=async()=>{
    const text=await readFile(join(lab.dir,'wire'),'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});
    return text.split('\n').filter(Boolean).map(line=>JSON.parse(line).what).filter(name=>name.startsWith('prompt-'));
  };
  const faults=[],opened=[];
  listener=await listenRuntimeLoopback(session.runtime,0,()=>faults.push('server'));
  let active=true;
  link=await pairRuntimeView({url:listener.url,access:session.devBrowser,activity:session.runtime.desktopActivity,
    current:()=>active,launch:url=>opened.push(url),closed(){active=false;}},home);
  assert.deepEqual(await mcp.call('pair',{view,code:link.code}),{ok:true,items:[]});
  assert.deepEqual(await mcp.call('open',{view,draft}),{ok:true});
  const started=performance.now();
  assert.equal(opened.length,1);
  assert.match(opened[0],/^http:\/\/127\.0\.0\.1:\d+\/chat#rundo-dev=[a-f0-9]{48}$/);
  phase='draft transfer';
  browser=await chromium.launch({executablePath,headless:true,chromiumSandbox:true,
    args:['--no-proxy-server','--disable-background-networking','--no-first-run','--disable-sync','--disable-component-update','--disable-extensions']});
  const context=await browser.newContext({viewport:{width:1110,height:780},locale:'zh-CN',colorScheme:'light',serviceWorkers:'block'});
  let receipts=0,approvals=0;
  await context.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==listener.url){faults.push('foreign');return route.abort();}
    if(request.method()==='POST'){
      if(url.pathname==='/v1/runtime/tasks')receipts++;
      if(url.pathname.endsWith('/approval'))approvals++;
    }
    return route.continue();
  });
  const page=await context.newPage(),l=s=>page.locator(s);
  page.setDefaultTimeout(9000);
  page.on('pageerror',()=>faults.push('page'));
  await page.goto(opened[0]);
  await l('#chat-status').filter({hasText:'尚未提交'}).waitFor();
  assert.equal(await l('#chat-message').inputValue(),draft);
  assert.equal(page.url(),listener.url+'/chat');
  assert.equal(receipts,0);assert.equal(approvals,0);assert.deepEqual(await prompts(),[]);
  assert.deepEqual(session.runtime.desktopActivity(),[]);
  if(output){await mkdir(output,{recursive:true});await page.screenshot({path:join(output,'handoff-1110.png')});}
  phase='user editing and approval';
  assert.equal(receipts,0);
  await l('#chat-message').fill(edited);await l('#chat-send').click();
  const approve=page.getByRole('button',{name:'批准执行',exact:true});
  await approve.waitFor();
  assert.equal(await l('#chat-thread details.approval pre').textContent(),edited);
  assert.equal(receipts,1);assert.equal(approvals,0);assert.deepEqual(await prompts(),[]);
  phase='review of pending status';
  const [pending]=session.runtime.desktopActivity();
  assert.equal(pending.attention,'task');
  const status=async()=>{
    await delay(250);
    const response=await mcp.call('status',{view});
    const {target}=response.items[0];
    assert.match(target,/^[a-f0-9]{32}$/);
    assert.deepEqual(response,{ok:true,items:session.runtime.desktopActivity().map(row=>({...row,target}))});
    assert.deepEqual(Object.keys(response.items[0]).sort(),['attention','ref','state','stopping','target']);
    return response.items[0];
  };
  const current=await status();
  assert.equal(current.state,'queued');
  phase='single row navigation with no approval, draft or raw id';
  const {target}=current;
  assert.deepEqual(await mcp.call('open',{view,draft,target}),{ok:false});
  await delay(Math.max(0,1550-(performance.now()-started)));
  assert.deepEqual(await mcp.call('open',{view,target:'0'.repeat(32)}),{ok:false,expired:true});
  assert.equal(opened.length,1);
  await delay(1550);
  assert.deepEqual(await mcp.call('open',{view,target}),{ok:true});
  const navigatedAt=performance.now();
  assert.equal(opened.length,2);
  assert.match(opened[1],/^http:\/\/127\.0\.0\.1:\d+\/chat#rundo-dev=[a-f0-9]{48}$/);
  const detail=await context.newPage();
  detail.setDefaultTimeout(6000);
  detail.on('pageerror',()=>faults.push('detail'));
  await detail.goto(opened[1]);
  await detail.getByRole('button',{name:'批准执行',exact:true}).waitFor();
  assert.equal(detail.url(),listener.url+'/chat');
  assert.equal(await detail.locator('#chat-message').inputValue(),'');
  assert.equal(await detail.locator('#chat-thread details.approval pre').textContent(),edited);
  assert.equal(await detail.locator('#chat-heading').textContent(),'任务 '+pending.ref);
  assert.equal(receipts,1);assert.equal(approvals,0);assert.deepEqual(await prompts(),[]);
  if(output)await detail.screenshot({path:join(output,'activity-task-1110.png')});
  await detail.close();
  phase='correlate approved prompt and visible reply';
  await approve.click();
  await l('#chat-thread').getByText(/本周有两项安排待确认/).waitFor();
  await l('#chat-thread').getByText('执行已完成。',{exact:true}).waitFor();
  const completed=await status();
  assert.equal(completed.state,'succeeded');assert.equal(completed.ref,pending.ref);assert.equal(completed.target,target);
  phase='revoke unredeemed browser link';
  await delay(Math.max(0,1550-(performance.now()-navigatedAt)));
  assert.deepEqual(await mcp.call('open',{view,draft}),{ok:true});
  assert.equal(opened.length,3);
  assert.deepEqual(await mcp.call('disconnect',{view}),{ok:true});
  for(let i=0;i<100&&active;i++)await delay(10);
  assert.ok(!active);
  assert.deepEqual(await mcp.call('status',{view}),{ok:false});
  const second=await context.newPage();
  second.setDefaultTimeout(5000);
  await second.goto(opened[2]);
  await second.locator('#chat-status').filter({hasText:'链接已使用或过期'}).waitFor();
  assert.equal(await second.locator('#chat-message').inputValue(),'');
  assert.equal(second.url(),listener.url+'/chat');
  await page.reload();await l('#chat-message:enabled').waitFor();
  assert.equal(await l('#chat-message').inputValue(),'');
  assert.equal(receipts,1);assert.equal(approvals,1);
  phase='isolation and exactly one approved message';
  const observed=await prompts();
  assert.deepEqual(observed,['prompt-'+edited]);
  assert.deepEqual(await lab.other(),[]);assert.deepEqual(faults,[]);
  console.log(JSON.stringify({draftOnlyBeforeClick:true,receipts,approvals,prompts:observed.length,
    statusOnly:true,scopedTarget:true,noActionOnOpen:true,unknownTargetRefused:true,unusedLinkRevoked:true,independentTab:true}));
}catch{
  throw Error('Desktop handoff failed at '+phase+' (private URLs and browser logs omitted).');
}finally{
  link?.close();await browser?.close();await mcp?.close();
  await listener?.close();await session?.close();await lab?.close();
  await rm(home,{recursive:true,force:true});
}
