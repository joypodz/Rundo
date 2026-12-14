import {launchKind,devNativePath,parseDevArgs,probeDevCodex,DevUsage,physicalExecutable,type DevKind} from './dev-options.ts';
import {randomUUID} from 'node:crypto';
import {openBrowser,canAutoOpen} from '../apps/server/src/terminal/open-browser.ts';
import {createDevPreview} from './dev-preview.ts';
import {lstat,mkdir,mkdtemp,readFile,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {basename,dirname,isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';
import {initWebCodex} from '../packages/protocol/src/local/codex.ts';
import {builtinAgent} from '../packages/protocol/src/agent/catalog.ts';
import {initLocalToken} from '../packages/protocol/src/local/token.ts';
import {startLocalRuntime} from '../apps/server/src/runtime/local.ts';
import {startRegisteredDev} from '../apps/server/src/runtime/local-command.ts';
import {createDevBrowserAccess} from '../apps/server/src/security/local-acceptance.ts';
import {reportStartup} from '../apps/server/src/runtime/startup-error.ts';
import {pairRuntimeView} from '../apps/server/src/terminal/desktop.ts';

type Kind=DevKind;
type Choice={kind:Kind;entry?:string;native?:string;temp?:string;scenario?:string};
const [provided,...args]=process.argv.slice(2);
const peer=fileURLToPath(new URL('../tests/helpers/acp-dev-peer.ts',import.meta.url));
const tty=!!(process.stdin.isTTY&&process.stdout.isTTY);
let question:AbortController|undefined;
let flags:ReturnType<typeof parseDevArgs>;
const snapshotName='local-dev.json';
const tempName=/^session-[A-Za-z0-9]{6}$/;
const kinds:Kind[]=['registered','codex','custom','fake','qoder'];
async function noFile(path:string){
  try{await lstat(path);return false;}
  catch(error){if(error instanceof Error&&'code' in error&&error.code==='ENOENT')return true;throw error;}
}
async function confirmedDir(path:string){
  const dir=await lstat(path);
  if(await realpath(path)!==path||!dir.isDirectory()||dir.uid!==process.getuid?.()||(dir.mode&0o077)!==0)
    throw Error('临时开发工作区未确认。');
  return dir;
}
async function ask(prompt:string){
  if(!tty)throw Error('需要交互式终端；也可以直接指定 --driver 和 --adapter。');
  const input=createInterface({input:process.stdin,output:process.stdout});
  const controller=new AbortController();question=controller;
  try{return (await input.question(prompt,{signal:controller.signal})).trim();}
  finally{if(question===controller)question=undefined;input.close();}
}
async function choose():Promise<Kind|'reset'|undefined>{
  const answer=await ask('\n1. 本机 Codex（已安装的程序）\n2. Custom ACP Agent\n3. Fake / Echo (No Cost)\n4. Reset & Fresh Workspace (temporary only)\n5. Local Qoder (ACP handshake)\n6. 适配器自带的 Codex\n选择 [1–6，Enter 取消]：');
  if(answer==='1')flags.native=await devNativePath();
  return ({'6':'codex','1':'codex','2':'custom','3':'fake','4':'reset','5':'qoder'} as const)[answer as '1'|'2'|'3'|'4'|'5'|'6'];
}

function devError(prefix:string,error:unknown){
  if(error instanceof DevUsage||error instanceof Error&&/^(?:用法：|模型聊天需要|Fake 模式不调用模型|需要交互式终端|未找到 Codex ACP|未找到可信的 pnpm|ACP 路径必须)/.test(error.message)){
    process.exitCode=1;console.error(prefix+'：'+error.message);
  }else reportStartup(prefix,error);
}

async function run(){
  flags=parseDevArgs(args);
  const {modelChat}=flags;
  if(flags.inspect){
    const inspector=await import('node:inspector');
    inspector.open(0,'127.0.0.1',false);
  }
  if(process.platform!=='linux'&&process.platform!=='darwin')throw Error('本机开发入口目前支持 macOS 和 Linux。');
  if(!provided||!isAbsolute(provided)||!/^rundo-dev-[A-Za-z0-9]{6}$/.test(basename(provided)))
    throw Error('请从 pnpm dev 启动。');
  const root=provided;await confirmedDir(root);
  const snapshot=join(root,snapshotName);
  let live:Awaited<ReturnType<typeof open>>|undefined;
  let desktop:Awaited<ReturnType<typeof pairRuntimeView>>|undefined;
  let remembered:Choice|undefined,preferredPort:number|undefined;
  let busy=false,stopping=false,sourcePending=false;
  let deferred:ReturnType<typeof setTimeout>|undefined;
  let stopResolve:()=>void=()=>{};
  const stopped=new Promise<void>(resolve=>{stopResolve=resolve;});

  async function prepare(kind:Kind,previous?:Choice):Promise<Choice|undefined>{
    if(kind==='registered')return {kind};
    let entry=previous?.entry;
    const native=previous?previous.native:flags.native;
    let files:Awaited<ReturnType<typeof probeDevCodex>>['files'];
    const scenario=kind==='fake'?previous?.scenario??flags.scenario??'stream':undefined;
    if(kind==='codex'){
      // The workspace lockfile owns the development adapter; startup never installs packages.
      const probe=await probeDevCodex(entry??flags.entry,native);
      files=probe.files;if(!files)throw new DevUsage(probe.reason!);
      if(flags.codexHttps&&files.native){
        if(probe.source==='legacy')throw new DevUsage('--codex-https 需要项目锁定版本的 Codex ACP 适配器。');
        files={...files,transport:'openai-https'};
      }
      entry=files.adapter.path;
    }else if(kind==='custom'||kind==='qoder'){
      entry=entry??flags.entry??await ask(kind==='qoder'?'请输入已安装的 qoder 可执行文件绝对路径：':'请输入 ACP 可执行文件绝对路径：');
      if(!entry)return;
      entry=await physicalExecutable(entry,kind==='custom');
    }
    if(previous?.temp)return {kind,entry,native:files?.native?.path,temp:previous.temp,scenario};
    const dir=await mkdtemp(join(root,'session-'));
    const workspace=join(dir,'workspace'),state=join(dir,'state');
    try{
      await mkdir(workspace,{mode:0o700});
      if(kind==='codex'){
        await initWebCodex(state,workspace,entry!,files);
      }else{
        await initLocalToken(state);
        if(kind==='fake'){
          await writeFile(join(workspace,'approval.txt'),'Rundo synthetic read approval sample\n',{mode:0o600});
          if(scenario==='artifact')await writeFile(join(workspace,'fixture.txt'),'模拟产物\n',{mode:0o600});
        }
        const executable=kind==='fake'?await realpath(process.execPath):entry!;
        // Only an explicit Qoder selection adds its built-in argv; generic
        // adapters keep their current invocation and are never run through a shell.
        const recipe=kind==='qoder'?builtinAgent('qoder'):undefined;
        const configuration={directory:state,tenant:'dev',owner:'developer',port:0,artifacts:kind==='fake',readApproval:kind==='fake',
          agent:{label:kind==='fake'?'Fake Echo':recipe?.manifest.displayName??'Custom ACP',workspace:'dev-workspace',root:workspace,executable,
            args:kind==='fake'?[peer,scenario??'stream']:recipe?.argv??[],
            searchPath:[...new Set([dirname(executable),...(recipe?[dirname(await realpath(process.execPath))]:[]),await realpath('/usr/bin'),await realpath('/bin')])]}};
        await writeFile(join(state,'server.json'),JSON.stringify(configuration),{flag:'wx',mode:0o600});
      }
      return {kind,entry,native:files?.native?.path,temp:basename(dir),scenario};
    }catch(error){await deleteTemp(basename(dir));throw error;}
  }

  async function deleteTemp(name:string){
    if(!tempName.test(name))return;
    const dir=join(root,name);
    if(await noFile(dir))return;
    await confirmedDir(dir);
    await rm(dir,{recursive:true,force:true});
  }
  async function open(choice:Choice,port?:number){
    if(modelChat&&choice.kind==='fake')console.log('Fake 模式不调用真实模型；模型聊天已关闭。');
    const access=createDevBrowserAccess(choice.kind==='codex',undefined,choice.kind==='fake');
    const preview=choice.kind==='registered'?undefined:createDevPreview(choice.kind!=='fake'&&!!modelChat);
    let handle:Awaited<ReturnType<typeof startLocalRuntime>>;
    if(choice.kind==='registered')handle=await startRegisteredDev(access,port,modelChat);
    else{
      if(!choice.temp||!tempName.test(choice.temp))throw Error('临时工作区未确认。');
      const dir=join(root,choice.temp);await confirmedDir(dir);
      const raw=JSON.parse(await readFile(join(dir,'state','server.json'),'utf8'));
      handle=await startLocalRuntime({...raw,...(choice.kind!=='fake'&&modelChat?{modelChat}:{}),...(port===undefined?{}:{port})},undefined,undefined,undefined,access,preview);
    }
    return {handle,preview,async close(){preview?.close();await handle.close();},choice,link:()=>handle.url+'/chat#rundo-dev='+access.issue(),access};
  }
  async function toggleDesktop(){
    if(desktop){desktop.close();return;}
    const current=live,activity=current?.handle.desktopActivity;
    if(!current||!activity||stopping)return;
    busy=true;
    try{
      const connection=await pairRuntimeView({
        url:current.handle.url,access:current.access,activity,chat:current.handle.desktopChat,current:()=>live===current&&!stopping&&!busy,
        launch(url){
          openBrowser(url,()=>console.error('无法打开浏览器。请检查默认浏览器后再试。'));
        },
        closed(){
          desktop=undefined;
          if(!stopping)console.log('Rundo 桌面连接已关闭。');
        },
      });
      desktop=connection;
      if(stopping||current!==live){desktop.close();return;}
      const code=connection.code.match(/.{4}/g)!.join(' ');
      console.log('Rundo 桌面配对码 '+code+'（两分钟有效，请勿分享）。允许在桌面聊天中发起待批任务、查看该会话回复。30 分钟后断开，按 d 可立即关闭。');
    }catch{console.error('无法配对。请检查本机私有目录或按 d 重试。');}
    finally{busy=false;}
  }
  async function remember(choice:Choice,port:number){
    const stage=join(root,'local-dev-'+randomUUID());
    await writeFile(stage,JSON.stringify({choice,port}),{mode:0o600,flag:'wx'});
    await rename(stage,snapshot);
  }
  function link(browser=false){
    if(!live)return;
    const chat=live.link();
    const runtime=live.choice.kind==='codex'?(live.choice.native?'explicit-native':'adapter-default'):undefined;
    if(tty){
      console.log('本机聊天链接（一次有效，5 分钟内打开，请勿分享）：\n'+chat);
      if(live.choice.kind==='fake')console.log('临时预览 · 合成数据 · 不调用真实 Agent');
      if(live.choice.native)console.log('本机程序 '+live.choice.native);
      if(flags.codexHttps&&live.choice.native)console.log('已选择 OpenAI HTTPS 流，使用 Codex 自身的登录和默认 OpenAI 地址。');
      if(runtime)console.log(runtime==='explicit-native'?'Codex ACP · 已向适配器指定本机 Codex（CODEX_PATH）':'Codex ACP · 由适配器选择 Codex（官方默认使用自带版本）');
    }else console.log(JSON.stringify({ready:true,mode:live.choice.kind,url:live.handle.url,chat,expiresInSeconds:300,...(runtime?{codexRuntime:runtime}:{})}));
    if(browser)openBrowser(chat,()=>console.error('浏览器未能自动打开，请复制终端的本机链接。'));
  }
  async function selectMode(kind:Kind,reset=false){
    const old=live;
    if(old&&!reset&&old.choice.kind===kind&&kind!=='custom'&&kind!=='qoder'&&kind!=='codex'){link();return;}
    const next=await prepare(kind);
    if(!next)return;
    if(stopping){if(next.temp)await deleteTemp(next.temp);return;}
    if(old&&!old.handle.pauseDev(reset?'reset':'switch')){
      if(next.temp)await deleteTemp(next.temp);
      console.log('当前有待批或在途任务。先批准、拒绝或等待任务结束，再切换。');
      return;
    }
    if(old){desktop?.close();live=undefined;await old.close();}
    try{
      live=await open(next,preferredPort);
      preferredPort=Number(new URL(live.handle.url).port);
      await remember(next,preferredPort);
    }catch(error){
      await live?.close();live=undefined;
      if(next.temp)await deleteTemp(next.temp);
      if(old)live=await open(old.choice,preferredPort);
      if(live)link();
      throw error;
    }
    if(reset&&old?.choice.temp)await deleteTemp(old.choice.temp);
    link();
  }
  function raw(on:boolean){
    if(!tty)return;
    process.stdin.setRawMode(on);
    if(on){process.stdin.on('data',key);process.stdin.resume();}
    else{process.stdin.off('data',key);process.stdin.pause();}
  }
  async function interactive(action:'a'|'r'){
    if(busy||stopping)return;
    busy=true;raw(false);
    try{
      if(action==='a'){
        if(flags.inspect){console.log('调试端口打开时仅支持临时预览。请退出后运行 pnpm dev:codex。');return;}
        flags.entry=undefined;flags.native=undefined;flags.scenario=undefined;
      }
      const selection=action==='r'?'reset':await choose();
      if(selection==='reset'){
        if(!live?.choice.temp){console.log('不会重置已登记的账本。此操作只作用于本次临时模式。');return;}
        if(await ask('只重置本次临时工作区和账本。请输入 reset 确认：')!=='reset')return;
        // Reset the current mode without asking again for an already pinned path.
        flags.entry=live.choice.entry;flags.native=live.choice.native;flags.scenario=live.choice.scenario;
        await selectMode(live.choice.kind,true);
      }else if(selection)await selectMode(selection);
    }catch(error){devError('未能切换开发模式',error);process.exitCode=undefined;}
    finally{busy=false;if(!stopping)raw(true);}
  }
  function key(data:Buffer){
    const value=data.toString();
    if(value==='q'||value==='\u0003'){void finish();return;}
    if(busy||stopping)return;
    if(value==='o'||value==='l')link(value==='o');
    else if(value==='d')void toggleDesktop();
    else if(value==='a'||value==='r')void interactive(value);
  }
  async function finish(reload=false){
    if(stopping)return;
    stopping=true;question?.abort();clearTimeout(deferred);raw(false);
    // A switch owns its own old/new pair. Let it stop before the supervisor cleans.
    while(busy)await new Promise(resolve=>setTimeout(resolve,25));
    try{desktop?.close();await live?.close();}
    finally{
      stopResolve();
      if(reload&&process.connected)process.send?.({type:'reload'},()=>{if(process.connected)process.disconnect();});
      else if(process.connected)process.disconnect();
    }
  }
  function reloadWhenIdle(){
    if(stopping)return;
    if(busy||!live||!live.handle.pauseDev('reload')){
      deferred=setTimeout(reloadWhenIdle,500);
      return;
    }
    void finish(true);
  }
  process.on('message',message=>{
    if(typeof message!=='object'||message===null||!('type' in message))return;
    if(message.type==='stop')void finish();
    if(message.type==='web'&&live?.preview&&!sourcePending&&!busy&&!stopping){live.preview.refresh();return;}
    if((message.type==='source'||message.type==='web')&&!sourcePending){
      sourcePending=true;
      console.log('检测到源码变化；无在途或待批任务时会重新加载。');
      reloadWhenIdle();
    }
  });
  const stop=()=>{void finish();};
  process.once('disconnect',stop);
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
  try{
    busy=true;
    if(!await noFile(snapshot)){
      const saved=JSON.parse(await readFile(snapshot,'utf8')) as {choice:Choice;port:number};
      if(!kinds.includes(saved.choice.kind)||!Number.isSafeInteger(saved.port)||saved.port<1||saved.port>65535)
        throw Error('开发会话状态未确认。');
      remembered=saved.choice;preferredPort=saved.port;
    }
    if(!remembered&&flags.local)flags.native=await devNativePath(flags.native);
    let kind=remembered?.kind??await launchKind(flags);
    if(!remembered&&flags.select){
      const selected=await choose();
      if(!selected)return;
      if(selected==='reset'){console.log('本次还没有可重置的临时工作区；不会清理已有登记。');return;}
      kind=selected;
    }
    const chosen=await prepare(kind,remembered);
    if(!chosen||stopping)return;
    live=await open(chosen,preferredPort);
    preferredPort=Number(new URL(live.handle.url).port);
    await remember(chosen,preferredPort);
    link(tty&&!flags.noOpen&&!remembered&&canAutoOpen());
    if(tty)console.log('o 打开浏览器 · l 新链接 · d 配对或断开桌面 · a 选择 Agent · r 重置临时工作区 · q 退出');
    busy=false;
    if(!stopping)raw(true);
    await stopped;
  }finally{
    busy=false;raw(false);clearTimeout(deferred);
    process.off('disconnect',stop);process.off('SIGINT',stop);process.off('SIGTERM',stop);
    if(!stopping)await finish();
  }
}

try{await run();}
catch(error){devError('无法启动开发服务',error);if(process.connected)process.disconnect();}
