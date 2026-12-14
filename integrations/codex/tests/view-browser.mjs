// Exercise the plugin's real MCP bundle and resource in an isolated host, not a native Codex window.
import {createRequire} from 'node:module';
import {mkdtemp,realpath,rm,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {pairDesktop} from '../../../apps/server/src/terminal/desktop.ts';
import {startup} from './helpers/client.mjs';
const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath,RUNDO_BROWSER_PROOFS:output}=process.env;
if(!tool||!executablePath)throw Error('Set RUNDO_BROWSER_TOOL and RUNDO_BROWSER_EXECUTABLE.');
if(output)await mkdir(output,{recursive:true});
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
const dir=await mkdtemp(join(await realpath(tmpdir()),'ui-'));
let mcp,chrome,session;
try{
mcp=await startup(dir,process.env.RUNDO_PLUGIN_PROOF_ROOT);
chrome=await chromium.launch({executablePath,headless:true,chromiumSandbox:true,args:['--disable-background-networking','--no-first-run','--disable-sync','--disable-component-update','--disable-extensions']});
const {tools}=await mcp.client.listTools();
const {contents:[doc]}=await mcp.client.readResource({uri:tools.find(t=>t.name==='rundo.home')._meta.ui.resourceUri});
for(const [width,height,theme] of [[1180,770,'light'],[320,680,'dark'],[768,700,'dark'],[375,760,'light']]){
  const ctx=await chrome.newContext({viewport:{width,height},colorScheme:theme,locale:'zh-CN'});
  const inspect=process.env.RUNDO_ACCESSIBILITY_TOOL&&await import('../../../tests/helpers/runtime-proof/accessibility.mjs')
    .then(m=>m.inspectAccessibility(ctx,'desktop',width,theme));
  const page=await ctx.newPage();
  const calls=[],errors=[],opens=[];
  page.setDefaultTimeout(4900);
  page.on('pageerror',err=>{errors.push(err.message);console.error('page error',err.message)});
  page.on('console',m=>{if(m.type()==='error')console.error('console',m.text().slice(0,200))});
  await page.route('**/*',route=>route.request().url()==='http://127.0.0.1:8109/test'?
    route.fulfill({contentType:'text/html',body:'<!doctype html><style>body{margin:0}iframe{height:100vh;width:100%;border:0;display:block}</style><iframe></iframe>'}):route.abort());
  await page.exposeFunction('routeApp',async msg=>{
    const {method,params}=msg;calls.push(method);
    if(method==='ui/initialize')return {
      protocolVersion:params.protocolVersion,hostInfo:{name:'Synthetic host',version:'1.0.0'},
      hostCapabilities:{serverTools:{},serverResources:{}},hostContext:{theme,displayMode:'fullscreen',availableDisplayModes:['fullscreen'],locale:'zh-CN',platform:'desktop'}
    };
    if(method==='tools/call')return mcp.client.callTool(params);
    if(method.startsWith('ui/notifications/'))return {};
    throw Error(method);
  });
  await page.goto('http://127.0.0.1:8109/test');
  const initial=await mcp.client.callTool({name:'rundo.home',arguments:{}});
  await page.evaluate(({text,initial})=>{
    const iframe=document.querySelector('iframe');
    window.addEventListener('message',async e=>{
      if(e.source!==iframe.contentWindow)return;
      const msg=e.data;
      const result=await window.routeApp(msg);
      if('id' in msg)e.source.postMessage({jsonrpc:'2.0',id:msg.id,result},'*');
      if(msg.method==='ui/notifications/initialized')e.source.postMessage({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:initial},'*');
    });
    iframe.srcdoc=text;
  },{text:doc.text,initial});
  const f=page.frameLocator('iframe'),L=s=>f.locator(s);
  await L('#starters button svg').first().waitFor({state:'attached'});
  await page.waitForTimeout(160);
  assert(calls.includes('ui/initialize'));assert(!calls.includes('tools/call'));
  const noOverflow=async()=>assert(await L('body').evaluate(n=>n.ownerDocument.documentElement.scrollWidth<=n.clientWidth&&[...n.querySelectorAll('button,textarea,dialog[open]')].filter(b=>b.offsetWidth).every(b=>b.getBoundingClientRect().right<=n.clientWidth+1)));
  await noOverflow();
  if(inspect)await inspect(L('body'),'home');
  if(output)await page.screenshot({path:join(output,'home-'+width+'.png')});
  assert.equal(await L('#starters').isVisible(),false);
  await L('#inputMode').click();await L('#composeBox [data-close]').click();
  await L('#starters button').first().click();assert.match(await L('#draft').inputValue(),/审查/);
  await L('#draft').fill('检查当前改动\n保留原始文件');
  await L('#composeBox [data-close]').click();
  await L('#activity').click();await L('#drawer').waitFor();await noOverflow();
  if(inspect)await inspect(L('body'),'empty');
  await page.keyboard.press('Escape');
  await L('#write').click();
  assert.equal(await L('#draft').inputValue(),'检查当前改动\n保留原始文件');
  await L('#send').click();await L('#manualPair summary').click();await L('#code').waitFor();await noOverflow();
  if(inspect)await inspect(L('body'),'code');
  await L('#code').fill('12');await L('#attach').click();assert.match(await L('#pairError').textContent(),/12/);
  let end=false;
  session=await pairDesktop({
    activity:targets=>[{ref:'ba9ae1af',state:'queued',attention:'task',stopping:false},{ref:'d0b1ee55',state:'running',attention:null,stopping:false},{ref:'ceadea11',state:'succeeded',attention:null,stopping:false}]
      .map((item,i)=>({...item,...(targets?{target:String(i+1).repeat(32)}:{})})),
    open:(draft,target)=>{opens.push({draft,target})},closed:()=>{end=true}
  },dir);
  await L('#code').fill(session.code);await L('#attach').click();await L('#composeBox').waitFor();
  await L('#composeBox [data-close]').click();await L('#activity').click();await L('#drawer').waitFor();
  assert.deepEqual(opens,[]);assert.match(await L('#feed').textContent(),/等待执行批准/);
  await L('[data-group="1"]').click();assert.match(await L('#feed').textContent(),/正在执行/);
  await L('[data-group="2"]').click();assert.match(await L('#feed').textContent(),/执行已结束/);
  await L('[data-group="0"]').click();await noOverflow();await page.waitForTimeout(220);
  if(inspect)await inspect(L('body'),'activity');
  if(output)await page.screenshot({path:join(output,'activity-'+width+'.png')});
  const item=L('#feed button');
  assert.match(await item.getAttribute('aria-label'),/ba9ae1af.*Web IM/);
  await item.focus();await page.keyboard.press('Enter');
  await L('#feedStatus').filter({hasText:'打开此任务'}).waitFor();
  assert.deepEqual(opens,[{draft:undefined,target:'1'.repeat(32)}]);
  await page.waitForTimeout(1550);
  await L('#drawer [data-close]').click();await L('#write').click();await L('#send').click();
  await L('#notice').filter({hasText:'已请求'}).waitFor();
  assert.deepEqual(opens,[{draft:undefined,target:'1'.repeat(32)},{draft:'检查当前改动\n保留原始文件',target:undefined}]);
  await L('#connect').click();await L('#leave').click();await page.waitForTimeout(90);
  assert(end);assert.doesNotMatch(await L('#feed').textContent(),/ba9ae1af/);assert.deepEqual(errors,[]);
  await ctx.close();console.log('PASS',width,theme);
}
}finally{session?.close();await chrome?.close();await mcp?.close();await rm(dir,{recursive:true,force:true});}
