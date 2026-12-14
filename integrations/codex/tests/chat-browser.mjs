// Real plugin bundle, browser UI, scoped Unix socket, Hono/SQLite and synthetic ACP.
// A synthetic MCP Apps host cannot validate Codex Desktop's own sidebar placement.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtemp,realpath,rm,readFile} from 'node:fs/promises';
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
let mcp,browser,lab,session,listener,link;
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
  const autoMode=inProcess&&process.argv.includes('--auto');
  const keys=autoMode?generateKeyPairSync('ed25519'):undefined;
  const gate=desktopTrustGate({scope:'a'.repeat(64),current:()=>true,issue:async()=>code,disconnect:()=>{simulatedView=undefined},notice(){}},{
    async read(){return saved;},async add(id){saved=id;},async remove(){saved=undefined;}
  });
  const chat=session.runtime.desktopChat(()=>Boolean(simulatedView));
  async function invoke(name,args){
    if(!inProcess)return mcp.call(name,args);
    if(name==='auto'&&keys&&!simulatedView){
      const {scope,nonce}=gate.challenge();
      const result=await gate.authenticate(nonce,{
        key:keys.publicKey.export({type:'spki',format:'der'}).toString('base64'),
        signature:sign(null,Buffer.from('rundo-desktop-v1:'+scope+':'+nonce),keys.privateKey).toString('base64'),
      });
      if(result.state==='ready'){simulatedView=args.view;return {ok:true,items:[],chat:true};}
      return {ok:false,...result};
    }
    if(name==='pair'&&args.code===code&&!simulatedView){simulatedView=args.view;return {ok:true,items:[],chat:true};}
    if(args.view!==simulatedView)return {ok:false};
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
  let pairedView,taskRef,submits=0;
  await page.exposeFunction('routeApp',async ({method,params})=>{
    if(method==='ui/initialize')return {protocolVersion:params.protocolVersion,
      hostInfo:{name:'Synthetic host',version:'1'},hostCapabilities:{serverTools:{},serverResources:{}},
      hostContext:{displayMode:'fullscreen',availableDisplayModes:['fullscreen'],locale:'zh-CN',platform:'desktop',
        theme:narrow?'dark':'light',...(!narrow?{'openai/occludingRects':[hostRect]}:{}),styles:{variables:{'--color-background-primary':paint}}}};
    if(method==='tools/call'){
      if(params.name==='rundo.pair'||params.name==='rundo.auto')pairedView=params.arguments.view;
      if(params.name==='rundo.chat_submit'){taskRef=params.arguments.ref;submits++;}
      return inProcess?{content:[],structuredContent:await invoke(params.name.slice(6),params.arguments)}:mcp.client.callTool(params);
    }
    return {};
  });
  const {tools}=await mcp.client.listTools();
  const {contents:[doc]}=await mcp.client.readResource({uri:tools.find(t=>t.name==='rundo.home')._meta.ui.resourceUri});
  await page.goto(url);
  await page.evaluate(text=>{
    const iframe=document.querySelector('iframe');
    window.addEventListener('message',async e=>{
      if(e.source!==iframe.contentWindow||!('id' in e.data))return;
      const result=await window.routeApp(e.data);
      e.source.postMessage({jsonrpc:'2.0',id:e.data.id,result},'*');
    });
    iframe.srcdoc=text;
  },doc.text);
  const frame=page.frameLocator('iframe'),L=s=>frame.locator(s);
  await L('#write').waitFor();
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
  const text='整理本周要核对的里程碑。';
  const box=L('#draft');
  assert.equal(await L('body').evaluate(n=>getComputedStyle(n).backgroundColor),paint);
  const dock=await L('.composer-dock').boundingBox();
  const host=await page.locator('#host').boundingBox();
  assert.ok(dock.y+dock.height<=host.y);
  const inset=await L('html').evaluate(n=>n.style.getPropertyValue('--host-dock'));
  assert.equal(inset,narrow?'76px':'112px');
  await L('#write').click();
  const dialog=await L('#composeBox').boundingBox();
  assert.ok(dialog.y+dialog.height<=host.y);
  await box.fill(text);
  await box.press('Escape');
  assert.equal(await box.isVisible(),false);
  assert.ok(await L('#write').evaluate(n=>n===n.ownerDocument.activeElement));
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
}finally{
  link?.close();await browser?.close();await mcp?.close();await listener?.close();
  await session?.close();await lab?.close();await rm(home,{recursive:true,force:true});
}
