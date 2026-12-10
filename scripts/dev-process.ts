import {LocalModelChat} from '../apps/server/src/gateway/model-chat.ts';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {lstat,mkdir,mkdtemp,readFile,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename,dirname,isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {fileURLToPath} from 'node:url';
import {initWebCodex} from '../apps/cli/src/commands/web-codex-init.ts';
import {resolveLocalCodexAdapter} from '../apps/cli/src/commands/try-codex.ts';
import {builtinAgent} from '../packages/protocol/src/agent/catalog.ts';
import {initLocalToken} from '../packages/protocol/src/local/token.ts';
import {startLocalRuntime} from '../apps/server/src/runtime/local.ts';
import {startRegisteredDev} from '../apps/server/src/runtime/local-command.ts';
import {createDevBrowserAccess} from '../apps/server/src/security/local-acceptance.ts';
import {reportStartup} from '../apps/server/src/runtime/startup-error.ts';

type Kind='registered'|'codex'|'custom'|'fake'|'qoder';
type Choice={kind:Kind;entry?:string;temp?:string;scenario?:string};
const [provided,...args]=process.argv.slice(2);
const peer=fileURLToPath(new URL('../tests/helpers/acp-dev-peer.ts',import.meta.url));
const tty=!!(process.stdin.isTTY&&process.stdout.isTTY);
let question:AbortController|undefined;
const flags={select:false,kind:undefined as Kind|undefined,entry:undefined as string|undefined,scenario:undefined as string|undefined};
let modelChat:LocalModelChat|undefined;
const scenarios=['stream','approval','artifact','failure','timeout'];
const snapshotName='local-dev.json';
const tempName=/^session-[A-Za-z0-9]{6}$/;
const kinds:Kind[]=['registered','codex','custom','fake','qoder'];
const help='pnpm dev [--select | --driver=codex|custom|fake|qoder] [--adapter <绝对路径>] [--chat-model=本机名称:标签] [--scenario=stream|approval|artifact|failure|timeout] | --login | --login-status | --doctor';

async function noFile(path:string){
  try{await lstat(path);return false;}
  catch(error){if(error instanceof Error&&'code' in error&&error.code==='ENOENT')return true;throw error;}
}
function parse(){
  for(let i=0;i<args.length;i++){
    const arg=args[i];
    if(arg==='--select'&&!flags.select)flags.select=true;
    else if(arg?.startsWith('--driver=')&&!flags.kind&&['codex','custom','fake','qoder'].includes(arg.slice(9)))flags.kind=arg.slice(9) as Kind;
    else if(arg?.startsWith('--chat-model=')&&!modelChat){
      const result=LocalModelChat.safeParse({provider:'ollama',model:arg.slice('--chat-model='.length)});
      if(!result.success)throw Error('模型聊天需要已安装的本机模型及显式标签，例如 gemma3:4b；不接受 cloud 型号。');
      modelChat=result.data;
    }
    else if(arg==='--adapter'&&!flags.entry&&args[i+1])flags.entry=args[++i];
    else if(arg?.startsWith('--scenario=')&&!flags.scenario&&scenarios.includes(arg.slice(11)))flags.scenario=arg.slice(11);
    else throw Error('用法：'+help);
  }
  if(modelChat&&flags.kind==='fake')throw Error('Fake 模式不调用模型。请去掉 --chat-model 或选择非 Fake 运行端。');
  if(flags.select&&(flags.kind||flags.entry)||flags.kind==='fake'&&flags.entry||flags.entry&&!isAbsolute(flags.entry)||
    flags.scenario&&flags.kind!=='fake')
    throw Error('用法：'+help);
}
async function confirmedDir(path:string){
  const dir=await lstat(path);
  if(await realpath(path)!==path||!dir.isDirectory()||dir.uid!==process.getuid?.()||(dir.mode&0o077)!==0)
    throw Error('临时开发工作区未确认。');
  return dir;
}
async function registeredExists(){
  const configured=process.env.RUNDO_HOME??process.env.RUNDO_DAEMON_DIR??join(homedir(),'.rundo');
  if(!isAbsolute(configured))return true;
  return !await noFile(join(configured,'server.json'))||
    ['RUNDO_DB_URL','RUNDO_REDIS_URL','REDIS_URL','RUNDO_STATEBUS_NAMESPACE','RUNDO_PLUGINS_DIR']
      .some(key=>process.env[key]!==undefined);
}
async function ask(prompt:string){
  if(!tty)throw Error('需要交互式终端；也可以直接指定 --driver 和 --adapter。');
  const input=createInterface({input:process.stdin,output:process.stdout});
  const controller=new AbortController();question=controller;
  try{return (await input.question(prompt,{signal:controller.signal})).trim();}
  finally{if(question===controller)question=undefined;input.close();}
}
async function choose():Promise<Kind|'reset'|undefined>{
  const answer=await ask('\n1. Local Codex (Real ACP)\n2. Custom ACP Agent\n3. Fake / Echo (No Cost)\n4. Reset & Fresh Workspace (temporary only)\n5. Local Qoder (ACP handshake)\n选择 [1–5，Enter 取消]：');
  return ({'1':'codex','2':'custom','3':'fake','4':'reset','5':'qoder'} as const)[answer as '1'|'2'|'3'|'4'|'5'];
}

function devError(prefix:string,error:unknown){
  if(error instanceof Error&&/^(?:用法：|模型聊天需要|Fake 模式不调用模型|需要交互式终端|未找到 Codex ACP|未找到可信的 pnpm|ACP 路径必须)/.test(error.message)){
    process.exitCode=1;console.error(prefix+'：'+error.message);
  }else reportStartup(prefix,error);
}

async function run(){
  parse();
  if(process.platform!=='linux'&&process.platform!=='darwin')throw Error('本机开发入口目前支持 macOS 和 Linux。');
  if(!provided||!isAbsolute(provided)||!/^rundo-dev-[A-Za-z0-9]{6}$/.test(basename(provided)))
    throw Error('请从 pnpm dev 启动。');
  const root=provided;await confirmedDir(root);
  const snapshot=join(root,snapshotName);
  let live:Awaited<ReturnType<typeof open>>|undefined;
  let remembered:Choice|undefined,preferredPort:number|undefined;
  let busy=false,stopping=false,sourcePending=false;
  let deferred:ReturnType<typeof setTimeout>|undefined;
  let stopResolve:()=>void=()=>{};
  const stopped=new Promise<void>(resolve=>{stopResolve=resolve;});

  async function prepare(kind:Kind,previous?:Choice):Promise<Choice|undefined>{
    if(kind==='registered')return {kind};
    let entry=previous?.entry;
    const scenario=kind==='fake'?previous?.scenario??flags.scenario??'stream':undefined;
    if(kind==='codex'){
      entry=entry??await resolveLocalCodexAdapter(flags.entry);
      if(!entry)return;
    }else if(kind==='custom'||kind==='qoder'){
      entry=entry??flags.entry??await ask(kind==='qoder'?'请输入已安装的 qoder 可执行文件绝对路径：':'请输入 ACP 可执行文件绝对路径：');
      if(!entry)return;
      if(!isAbsolute(entry))throw Error('ACP 路径必须是绝对路径。');
      entry=await realpath(entry).catch(()=>{throw Error('ACP 路径必须指向已安装的可执行文件。');});
    }
    if(previous?.temp)return {kind,entry,temp:previous.temp,scenario};
    const dir=await mkdtemp(join(root,'session-'));
    const workspace=join(dir,'workspace'),state=join(dir,'state');
    try{
      await mkdir(workspace,{mode:0o700});
      if(kind==='codex'){
        await initWebCodex(state,workspace,entry!);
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
      return {kind,entry,temp:basename(dir),scenario};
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
    let handle:Awaited<ReturnType<typeof startLocalRuntime>>;
    if(choice.kind==='registered')handle=await startRegisteredDev(access,port,modelChat);
    else{
      if(!choice.temp||!tempName.test(choice.temp))throw Error('临时工作区未确认。');
      const dir=join(root,choice.temp);await confirmedDir(dir);
      const raw=JSON.parse(await readFile(join(dir,'state','server.json'),'utf8'));
      handle=await startLocalRuntime({...raw,...(choice.kind!=='fake'&&modelChat?{modelChat}:{}),...(port===undefined?{}:{port})},undefined,undefined,undefined,access);
    }
    return {handle,choice,link:()=>handle.url+'/chat#rundo-dev='+access.issue()};
  }
  async function remember(choice:Choice,port:number){
    const stage=join(root,'local-dev-'+randomUUID());
    await writeFile(stage,JSON.stringify({choice,port}),{mode:0o600,flag:'wx'});
    await rename(stage,snapshot);
  }
  function link(browser=false){
    if(!live)return;
    const chat=live.link();
    console.log(JSON.stringify({ready:true,mode:live.choice.kind,url:live.handle.url,chat,expiresInSeconds:300}));
    if(browser){
      const child=spawn(process.platform==='darwin'?'/usr/bin/open':'xdg-open',[chat],{shell:false,stdio:'ignore'});
      child.once('error',()=>console.error('浏览器未能自动打开，请复制上一行的本机链接。'));
    }
  }
  async function selectMode(kind:Kind,reset=false){
    const old=live;
    if(old&&!reset&&old.choice.kind===kind&&kind!=='custom'&&kind!=='qoder'){link();return;}
    const next=await prepare(kind);
    if(!next)return;
    if(stopping){if(next.temp)await deleteTemp(next.temp);return;}
    if(old&&!old.handle.pauseDev(reset?'reset':'switch')){
      if(next.temp)await deleteTemp(next.temp);
      console.log('当前有待批或在途任务。先批准、拒绝或等待任务结束，再切换。');
      return;
    }
    if(old){live=undefined;await old.handle.close();}
    try{
      live=await open(next,preferredPort);
      preferredPort=Number(new URL(live.handle.url).port);
      await remember(next,preferredPort);
    }catch(error){
      await live?.handle.close();live=undefined;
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
      const selection=action==='r'?'reset':await choose();
      if(selection==='reset'){
        if(!live?.choice.temp){console.log('不会重置已登记的账本。此操作只作用于本次临时模式。');return;}
        if(await ask('只重置本次临时工作区和账本。请输入 reset 确认：')!=='reset')return;
        // Reset the current mode without asking again for an already pinned path.
        flags.entry=live.choice.entry;flags.scenario=live.choice.scenario;
        await selectMode(live.choice.kind,true);
      }else if(selection){flags.entry=undefined;flags.scenario=undefined;await selectMode(selection);}
    }catch(error){devError('未能切换开发模式',error);process.exitCode=undefined;}
    finally{busy=false;if(!stopping)raw(true);}
  }
  function key(data:Buffer){
    const value=data.toString();
    if(value==='q'||value==='\u0003'){void finish();return;}
    if(busy||stopping)return;
    if(value==='o')link(true);
    else if(value==='a'||value==='r')void interactive(value);
  }
  async function finish(reload=false){
    if(stopping)return;
    stopping=true;question?.abort();clearTimeout(deferred);raw(false);
    // A switch owns its own old/new pair. Let it stop before the supervisor cleans.
    while(busy)await new Promise(resolve=>setTimeout(resolve,25));
    try{await live?.handle.close();}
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
    if(message.type==='source'&&!sourcePending){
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
    let kind=remembered?.kind??flags.kind??(flags.entry?'codex':undefined);
    if(!remembered&&flags.select){
      const selected=await choose();
      if(!selected)return;
      kind=selected==='reset'?'fake':selected;
    }
    kind??=await registeredExists()?'registered':'codex';
    const chosen=await prepare(kind,remembered);
    if(!chosen||stopping)return;
    live=await open(chosen,preferredPort);
    preferredPort=Number(new URL(live.handle.url).port);
    await remember(chosen,preferredPort);
    link();
    if(tty)console.log('o 打开浏览器 · a 选择 Agent · r 重置临时工作区 · q 退出');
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
