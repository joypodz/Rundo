// Real plugin bundle, browser UI, scoped Unix socket, Hono/SQLite and synthetic ACP.
// A synthetic MCP Apps host cannot validate Codex Desktop's own sidebar placement.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,realpath,rm,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {generateKeyPairSync,randomBytes,randomUUID,sign} from 'node:crypto';
import {desktopTrustGate} from '../../../apps/server/src/terminal/desktop-trust.ts';
import {desktopRequest} from '../../../packages/core/src/session/desktop.ts';
import {startup} from './helpers/client.mjs';
import {pairRuntimeView} from '../../../apps/server/src/terminal/desktop.ts';
import {directoryLab} from '../../../tests/helpers/runtime-proof/directory.ts';
import {listenRuntimeLoopback} from '../../../apps/server/src/runtime/loopback.ts';

const {RUNDO_BROWSER_TOOL:tool,RUNDO_BROWSER_EXECUTABLE:executablePath}=process.env;
if(!tool||!executablePath)throw Error('Set RUNDO_BROWSER_TOOL and RUNDO_BROWSER_EXECUTABLE.');
const {chromium}=createRequire(join(tool,'proof.cjs'))('playwright-core');
const home=await realpath(await mkdtemp('/tmp/rd-chat-'));
const inProcess=process.argv.includes('--in-process');
let mcp,browser,lab,session,listener,link,otherLab,otherSession;
try{
  mcp=await startup(home,process.env.RUNDO_PLUGIN_PROOF_ROOT);
  lab=await directoryLab();
  const peer=fileURLToPath(new URL('../../../tests/helpers/runtime-proof/hold-peer.mjs',import.meta.url));
  session=await lab.start({...lab.config,agent:{...lab.config.agent,args:[peer,lab.dir]}});
  const errors=[],opened=[];
  const origin='http://127.0.0.1:18920';
  if(inProcess)session.runtime.bindLoopback(origin);
  else listener=await listenRuntimeLoopback(session.runtime,0,()=>errors.push('server'));
  const otherMessage='unrelated web-only message';
  const outside=await session.call('',{messageId:randomUUID(),text:otherMessage});
  assert.equal(outside.status,201);
  const {task:outsideTask}=await outside.json();
  if(!inProcess)link=await pairRuntimeView({url:listener.url,access:session.devBrowser,activity:session.runtime.desktopActivity,
    chat:session.runtime.desktopChat,current:()=>true,launch:url=>opened.push(url),closed(){}},home);
  // Sandbox variant stubs only the socket transport; never substitute it when claiming an IPC pass.
  const code=link?.code??'123456781234';
  let simulatedView,saved;
  const webmcp=process.argv.includes('--webmcp');
  const autoMode=inProcess&&process.argv.includes('--auto')&&!webmcp;
  const keys=autoMode?generateKeyPairSync('ed25519'):undefined;
  const gate=desktopTrustGate({scope:'a'.repeat(64),current:()=>true,issue:async()=>code,disconnect:()=>{simulatedView=undefined},notice(){}},{
    async read(){return saved;},async add(id){saved=id;},async remove(){saved=undefined;}
  });
  let chat,target=session;
  function establish(view){
    simulatedView=view;
    chat=target.runtime.desktopChat(()=>simulatedView===view&&target.runtime!==undefined);
    return {ok:true,items:[],chat:true};
  }
  async function invoke(name,args){
    if(!inProcess)return mcp.call(name,args);
    if(name==='auto'&&keys&&!simulatedView){
      const {scope,nonce}=gate.challenge();
      const result=await gate.authenticate(nonce,{
        key:keys.publicKey.export({type:'spki',format:'der'}).toString('base64'),
        signature:sign(null,Buffer.from('rundo-desktop-v1:'+scope+':'+nonce),keys.privateKey).toString('base64'),
      });
      if(result.state==='ready')return establish(args.view);
      return {ok:false,...result};
    }
    if(name==='pair'&&args.code===code&&!simulatedView)return establish(args.view);
    if(!simulatedView||args.view!==simulatedView)return {ok:false};
    if(name==='disconnect'){simulatedView=undefined;return {ok:true};}
    if(name==='open'){opened.push('unexpected browser launch');return {ok:false};}
    const {view,...payload}=args;
    const request=desktopRequest({type:name.replaceAll('_','-'),...payload});
    return request?.type.startsWith('chat-')?chat(request):{ok:false};
  }

  browser=await chromium.launch({executablePath,headless:true,chromiumSandbox:true,
    args:['--disable-background-networking','--no-first-run','--disable-sync','--disable-component-update','--disable-extensions']});
  const narrow=process.argv.includes('--narrow'),paint=narrow?'rgb(31, 31, 31)':'rgb(255, 255, 255)';
  const viewport=narrow?{width:320,height:410}:{width:780,height:700};
  const hostHeight=narrow?58:94;
  const hostRect={x:12,y:viewport.height-hostHeight-8,width:viewport.width-24,height:hostHeight};
  const page=await browser.newPage({viewport,colorScheme:narrow?'dark':'light'});
  page.setDefaultTimeout(8000);
  page.on('pageerror',error=>errors.push(error.message));
  const url='http://127.0.0.1:8109/test';
  await page.route('**/*',route=>route.request().url()===url?route.fulfill({
    contentType:'text/html',body:'<!doctype html><style>body{margin:0}iframe{position:fixed;inset:0;height:100vh;width:100%;border:0}#host{position:fixed;z-index:1;left:12px;right:12px;bottom:8px;height:'+hostHeight+'px;box-sizing:border-box}</style><iframe></iframe><input id="host" aria-label="Codex 原生输入" placeholder="随心输入">'
  }):route.abort());
  let pairedView,taskRef,submits=0,approvals=0,contexts=[],ipcTimes=[];
  await page.exposeFunction('routeApp',async ({method,params})=>{
    if(method==='ui/initialize')return {protocolVersion:params.protocolVersion,
      hostInfo:{name:'Synthetic host',version:'1'},hostCapabilities:{serverTools:{},serverResources:{},updateModelContext:{text:{}}},
      hostContext:{displayMode:'fullscreen',availableDisplayModes:['fullscreen'],locale:'zh-CN',platform:'desktop',
        theme:narrow?'dark':'light',...(!narrow?{'openai/occludingRects':[hostRect]}:{}),styles:{variables:{'--color-background-primary':paint}}}};
    if(method==='ui/update-model-context'){contexts.push(params);return {};}
    if(method==='tools/call'){
      if(params.name==='rundo.pair'||params.name==='rundo.auto')pairedView=params.arguments.view;
      if(params.name==='rundo.chat_submit'){taskRef=params.arguments.ref;submits++;}
      if(params.name==='rundo.chat_approve')approvals++;
      if(params.name.startsWith('rundo.chat_'))ipcTimes.push(performance.now());
      if(!inProcess)return mcp.client.callTool(params);
      const actual=await invoke(params.name.slice(6),params.arguments);
      // Lose one response after a real SQLite write. The page must read the same reference.
      if(webmcp&&params.name==='rundo.chat_submit'&&submits===2)return {content:[],structuredContent:{ok:false}};
      return {content:[],structuredContent:actual};
    }
    return {};
  });
  const {tools}=await mcp.client.listTools();
  assert.equal(tools.some(t=>t.name==='rundo_dispatch'),false);
  const {contents:[doc]}=await mcp.client.readResource({uri:tools.find(t=>t.name==='rundo.home')._meta.ui.resourceUri});
  const webmcpFixture=`<script>
    const fixture={history:[],tool:null,visibility:'visible'};
    window.pageToolFixture=fixture;
    Object.defineProperty(document,'visibilityState',{get:()=>fixture.visibility});
    Object.defineProperty(document,'modelContext',{value:{
      registerTool(tool,{signal}){
        fixture.tool=tool;fixture.history.push(tool);
        signal.addEventListener('abort',()=>{if(fixture.tool===tool)fixture.tool=null;},{once:true});
      }
    }});
  </script>`;
  await page.goto(url);
  async function mount(text){await page.evaluate(text=>{
    const iframe=document.querySelector('iframe');
    window.addEventListener('message',async e=>{
      if(e.source!==iframe.contentWindow||!('id' in e.data))return;
      const result=await window.routeApp(e.data);
      e.source.postMessage({jsonrpc:'2.0',id:e.data.id,result},'*');
    });
    iframe.srcdoc=text;
  },webmcp?text.replace('<head>','<head>'+webmcpFixture):text);}
  await mount(doc.text);
  const frame=page.frameLocator('iframe'),L=s=>frame.locator(s);
  await L('#inputMode').waitFor();
  assert.equal(await L('#draft').isVisible(),false);
  assert.equal(await page.getByRole('textbox').count(),1);
  await page.locator('#host').fill('Codex 独立草稿');
  if(autoMode){
    await L('#autoStatus').filter({hasText:'指纹'}).waitFor();
    assert.equal(await L('#code').isVisible(),false);
    assert.equal(await gate.confirm(),true);
  }else{
    await L('#connect').click();
    await L('#manualPair summary').click();
    await L('#code').fill(code);
    await L('#attach').click();
  }
  await L('#state').filter({hasText:'已连接'}).waitFor();
  assert.equal((await invoke('chat_read',{view:pairedView,ref:outsideTask.id.replaceAll('-',''),after:0,offset:0})).ok,false);
  await page.locator('#host').press('Enter');
  assert.equal(submits,0);
  if(webmcp){
    const fixture=(fn,arg)=>L('html').evaluate(fn,arg);
    const propose=text=>fixture((_,input)=>window.pageToolFixture.tool.execute({text:input}),text);
    const mode=displayMode=>page.evaluate(displayMode=>{
      const node=document.querySelector('iframe');
      node.contentWindow.postMessage({jsonrpc:'2.0',method:'ui/notifications/host-context-changed',params:{displayMode}},'*');
    },displayMode);
    const stale=index=>fixture((_,last)=>window.pageToolFixture.history[last].execute({text:'stale task'}),index);
    const pairAgain=async()=>{
      await L('#connect').click();await L('#manualPair summary').click();
      await L('#code').fill(code);await L('#attach').click();
      await L('#state').filter({hasText:'已连接'}).waitFor();
    };
    await L('#nativeGuide').filter({hasText:'原生输入框'}).waitFor();
    assert.equal(await L('#write').isVisible(),false);
    assert.equal(await L('#starters').isVisible(),false);
    assert.equal(await L('#draft').isVisible(),false);
    assert.equal(submits,0); // The ordinary outer Codex input Enter above was not routed.
    assert.equal(await page.getByRole('textbox').count(),1);
    const baseline=session.runtime.desktopActivity().length;
    // Even an unexpected host invocation can only stage a local draft.
    assert.equal((await propose('帮我审查当前改动')).state,'draft_pending_confirmation');
    assert.equal(session.runtime.desktopActivity().length,baseline);
    await L('#discardProposal').click();
    assert.equal((await propose('Burst-1')).state,'draft_pending_confirmation');
    assert.equal((await propose('Burst-1')).state,'draft_pending_confirmation');
    assert.equal((await propose('非当前草稿')).state,'draft_exists');
    assert.equal(await L('#pageProposalText').textContent(),'Burst-1');
    assert.equal(submits,0);
    await L('#confirmProposal').evaluate(button=>button.click()); // programmatic click is not consent
    assert.equal(submits,0);
    await L('#confirmProposal').click();
    const first=L('.turn').filter({hasText:'Burst-1'});
    await first.getByRole('button',{name:'批准执行',exact:true}).waitFor();
    assert.match(await first.locator('.executor').textContent(),/First ACP/);
    assert.equal(session.runtime.desktopActivity().length,baseline+1);
    assert.equal(approvals,0);
    assert.equal(await readFile(join(lab.dir,'wire'),'utf8').catch(e=>e.code==='ENOENT'?'':Promise.reject(e)),'');
    await first.getByRole('button',{name:'批准执行',exact:true}).click();
    assert.equal((await propose('Burst-2')).state,'draft_pending_confirmation');
    await L('#confirmProposal').click();
    const second=L('.turn').filter({hasText:'Burst-2'});
    await second.getByRole('button',{name:'批准执行',exact:true}).waitFor().catch(async error=>{console.error({submits,approvals,activity:session.runtime.desktopActivity().map(t=>t.state),turns:await L('#conversation').textContent()});throw error;});
    assert.equal(submits,2);
    assert.equal(session.runtime.desktopActivity().length,baseline+2);
    await second.getByRole('button',{name:'批准执行',exact:true}).click();
    await writeFile(join(lab.dir,'release-2'),'');
    const pump=setInterval(()=>{void session.runtime.pump().catch(err=>errors.push(err.message));},35);
    try{
      await second.locator('.agent-message').filter({hasText:'回复 2'}).waitFor();
      assert.doesNotMatch(await first.locator('.agent-message').textContent(),/回复 2/);
      await writeFile(join(lab.dir,'release-1'),'');
      await first.locator('.agent-message').filter({hasText:'回复 1'}).waitFor();
      assert.doesNotMatch(await second.locator('.agent-message').textContent(),/回复 1/);
    }finally{clearInterval(pump);}
    assert.equal(approvals,2);
    assert.deepEqual(opened,[]);
    // A host display change, hidden frame, and disconnect each retire the prior registration.
    await mode('inline');
    await L('#nativeGuide').filter({hasText:'未能启用'}).waitFor();
    assert.equal((await stale(0)).state,'unavailable');
    await mode('fullscreen');
    await L('#nativeGuide').filter({hasText:'原生输入框'}).waitFor();
    await propose('丢弃隐藏草稿');
    await fixture(()=>{window.pageToolFixture.visibility='hidden';document.dispatchEvent(new Event('visibilitychange'));});
    assert.equal(await L('#pageProposal').isVisible(),false);
    assert.equal((await stale(1)).state,'unavailable');
    await fixture(()=>{window.pageToolFixture.visibility='visible';document.dispatchEvent(new Event('visibilitychange'));});
    await L('#nativeGuide').filter({hasText:'原生输入框'}).waitFor();
    await L('#connect').click();await L('#leave').click();
    await L('#state').filter({hasText:'未连接'}).waitFor();
    assert.equal((await stale(2)).state,'unavailable');
    assert.equal(submits,2);
    assert.ok(contexts.some(item=>item.content?.[0]?.text?.includes('rundo_dispatch')));
    assert.ok(contexts.some(item=>item.content?.length===0));
    assert.ok(contexts.every(item=>!JSON.stringify(item).includes('Burst-')));
    assert.ok(ipcTimes.slice(1).every((time,i)=>time-ipcTimes[i]>=100));
    if(inProcess){
      otherLab=await directoryLab();
      otherSession=await otherLab.start({...otherLab.config,agent:{...otherLab.config.agent,workspace:'other-lab'}});
      otherSession.runtime.bindLoopback(origin);
      target=otherSession;
      const previousRef=taskRef;
      const {contents:[other]}=await mcp.client.readResource({uri:tools.find(t=>t.name==='rundo.activity')._meta.ui.resourceUri});
      await page.reload();await mount(other.text);
      await L('#drawer').waitFor();
      await L('#drawer [data-close]').click();
      await pairAgain();
      assert.equal(await fixture(()=>window.pageToolFixture.history.length),0);
      assert.deepEqual(await invoke('chat_read',{view:pairedView,ref:previousRef,after:0,offset:0}),{ok:false,reason:'unknown'});
      assert.equal(otherSession.runtime.desktopActivity().length,0);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS WebMCP fixture: native input separation; confirmation and exact receipts; B before A; stale/inactive/other surface refused.');
  }else{
  const text='整理本周要核对的里程碑。';
  const box=L('#draft');
  assert.equal(await L('body').evaluate(n=>getComputedStyle(n).backgroundColor),paint);
  const dock=await L('.composer-dock').boundingBox();
  const host=await page.locator('#host').boundingBox();
  assert.ok(dock.y+dock.height<=host.y);
  const inset=await L('html').evaluate(n=>n.style.getPropertyValue('--host-dock'));
  assert.equal(inset,narrow?'76px':'112px');
  await L('#inputMode').click();
  const dialog=await L('#composeBox').boundingBox();
  assert.ok(dialog.y+dialog.height<=host.y);
  await box.fill(text);
  await box.press('Escape');
  assert.equal(await box.isVisible(),false);
  assert.ok(await L('#inputMode').evaluate(n=>n===n.ownerDocument.activeElement));
  await L('#write').click();
  assert.equal(await box.inputValue(),text);
  assert.equal(await page.locator('#host').inputValue(),'Codex 独立草稿');
  await box.evaluate(n=>{
    n.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    n.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,isComposing:true}));
    n.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
  });
  assert.equal(await L('.turn').count(),0);
  await box.press('Shift+Enter');
  assert.match(await box.inputValue(),/\n/);
  await box.fill(text);
  await box.press('Enter');
  const approve=frame.getByRole('button',{name:'批准执行',exact:true});
  await approve.waitFor();
  assert.equal(await L('.user-message').textContent(),text);
  assert.equal(await L('#draft').inputValue(),'');
  assert.equal(await L('#composeBox').isVisible(),false);
  assert.equal(submits,1);
  assert.deepEqual(session.runtime.desktopActivity().map(t=>t.state),['queued','queued']);
  assert.equal(await readFile(join(lab.dir,'wire'),'utf8').catch(e=>e.code==='ENOENT'?'':Promise.reject(e)),'');
  assert.deepEqual(await invoke('chat_read',{view:randomBytes(16).toString('hex'),ref:taskRef,after:0,offset:0}),{ok:false});
  await approve.click();
  if(inProcess)for(let i=0;i<25;i++){await session.runtime.pump();await new Promise(r=>setTimeout(r,25));}
  await L('.agent-message').filter({hasText:'本周有两项安排待确认'}).waitFor();
  await L('.turn [role=status]').filter({hasText:'执行已结束'}).waitFor();
  assert.deepEqual(opened,[]);
  assert.equal(await L('#welcome').isVisible(),false);
  const dockAfter=await L('.composer-dock').boundingBox();
  assert.ok(Math.abs(dockAfter.y+dockAfter.height-dock.y-dock.height)<=2);
  const layout=await L('body').evaluate(n=>({w:n.clientWidth,sw:n.scrollWidth,h:n.clientHeight,sh:n.scrollHeight}));
  assert.ok(layout.sw<=layout.w+1&&layout.sh<=layout.h+1);
  if(process.env.RUNDO_UI_SCREENSHOT)await page.screenshot({path:process.env.RUNDO_UI_SCREENSHOT});
  assert.equal(await L('#conversation').getByText(otherMessage).count(),0);
  const wire=(await readFile(join(lab.dir,'wire'),'utf8')).trim().split('\n').map(line=>JSON.parse(line).what);
  assert.deepEqual(wire.filter(x=>x.startsWith('prompt-')),['prompt-'+text]);
  await L('#connect').click();await L('#leave').click();
  await L('#state').filter({hasText:'未连接'}).waitFor();
  assert.equal(await L('.turn').count(),0);
  assert.deepEqual(await invoke('chat_read',{view:pairedView,ref:taskRef,after:0,offset:0}),{ok:false});
  if(autoMode){
    await page.reload();
    await page.evaluate(text=>{
      const iframe=document.querySelector('iframe');
      window.addEventListener('message',async e=>{
        if(e.source!==iframe.contentWindow||!('id' in e.data))return;
        const result=await window.routeApp(e.data);
        e.source.postMessage({jsonrpc:'2.0',id:e.data.id,result},'*');
      });
      iframe.srcdoc=text;
    },doc.text);
    await page.locator('#host').focus();
    await L('#state').filter({hasText:'已连接'}).waitFor();
    assert.equal(await L('#pair').isVisible(),false);
    assert.ok(await page.locator('#host').evaluate(n=>n===document.activeElement));
    await page.locator('#host').press('Enter');
    assert.equal(submits,1);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS desktop chat ('+(inProcess?'in-process transport fixture':'real Unix socket')+'): in-place reply; exactly one approved prompt; other task refused; no browser launch; pairing revoked.');
  }
}finally{
  link?.close();await browser?.close();await mcp?.close();await listener?.close();
  await otherSession?.close();await otherLab?.close();await session?.close();await lab?.close();await rm(home,{recursive:true,force:true});
}
