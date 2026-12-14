import {lstat,mkdir,mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createLocalBrowserAccess} from '../security/local-acceptance.ts';
import {startLocalRuntime,inspectPrivateRuntimeDb} from '../runtime/local.ts';
import {enrollLocalRuntime} from '../runtime/local-enrollment.ts';
import {inspectPluginInventory} from '../runtime/plugin-inventory.ts';
import {diagnoseLocalWeb,runLocalWebCommand} from '../runtime/local-command.ts';
import {readConfig} from '../runtime/config-file.ts';
import {applyRuntimeEnvironment} from '../runtime/environment-overlay.ts';
import {LocalStartupFailure,reportStartup,startupStep} from '../runtime/startup-error.ts';
import {pairRuntimeView} from './desktop.ts';
import {canAutoOpen,openBrowser} from './open-browser.ts';
import {initWebCodex} from '@rundo/protocol/local-codex';
import {installedLaunch,localProfile,parseEntry,setupLocal,SetupError,withCodexHttps,type EntryFlags} from './local-onboarding.ts';

const tty=Boolean(process.stdin.isTTY&&process.stdout.isTTY);
const openFailed=()=>console.error('未能打开浏览器。请复制终端中的链接，或按 l 获取新链接。');

async function serve(config:unknown,noOpen:boolean,env?:NodeJS.ProcessEnv,dbUrl?:string){
  const stop=Promise.withResolvers<void>();
  let stopping=false,pairing=false;
  let paired:Awaited<ReturnType<typeof pairRuntimeView>>|undefined;
  function finish(){stopping=true;stop.resolve();}
  process.once('SIGINT',finish);process.once('SIGTERM',finish);
  const wasRaw=process.stdin.isRaw;
  try{
    const access=createLocalBrowserAccess();
    const plugins=env?await startupStep('PLUGINS',()=>inspectPluginInventory(env)):undefined;
    const handle=await startLocalRuntime(config,plugins,dbUrl,undefined,access);
    function link(open:boolean){
      const url=handle.url+'/chat#rundo-open='+access.issue();
      console.log('本机一次性链接，5 分钟内有效，请勿分享。\n'+url);
      if(open)openBrowser(url,openFailed);
    }
    async function toggle(){
      if(pairing||!handle.desktopActivity||stopping)return;
      if(paired){paired.close();return;}
      pairing=true;
      try{
        paired=await pairRuntimeView({access,url:handle.url,activity:handle.desktopActivity,chat:handle.desktopChat,
          current:()=>!stopping,launch:url=>openBrowser(url,openFailed),
          closed(){paired=undefined;if(!stopping)console.log('桌面已断开。');}});
        if(stopping){paired.close();return;}
        console.log('桌面配对码 '+paired.code.match(/.{4}/g)!.join(' ')+'，2 分钟内有效，请勿分享。可在桌面发起待批任务、查看该会话回复，30 分钟后断开。');
      }catch{console.error('未能开启桌面配对。请检查本机私有目录后重试。');}
      finally{pairing=false;}
    }
    function key(data:Buffer){
      const input=data.toString();
      if(input==='q'||input==='\u0003')finish();
      else if(!stopping&&(input==='o'||input==='l'))link(input==='o');
      else if(input==='d')void toggle();
    }
    try{
      if(tty){
        process.stdin.setRawMode(true);process.stdin.on('data',key);process.stdin.resume();
        link(!noOpen&&canAutoOpen());
        console.log('o 打开浏览器 · l 新链接 · d 配对或断开桌面 · q 退出');
      }else{
        // Never pipe an authentication grant or owner token to a process manager.
        console.log(JSON.stringify({ready:true,url:handle.url,chat:handle.url+'/chat'}));
      }
      await stop.promise;
    }finally{
      if(tty){process.stdin.off('data',key);process.stdin.setRawMode(Boolean(wasRaw));process.stdin.pause();}
      stopping=true;paired?.close();
      await handle.close();
    }
  }finally{process.off('SIGINT',finish);process.off('SIGTERM',finish);}
}

async function temporary(flags:EntryFlags){
  const launch=await installedLaunch(flags.native,flags.adapter);
  const directory=await realpath(await mkdtemp(join(tmpdir(),'rundo-session-')));
  const stat=await lstat(directory,{bigint:true});
  try{
    const home=join(directory,'state'),workspace=join(directory,'workspace');
    await mkdir(workspace,{mode:0o700});
    await initWebCodex(home,workspace,launch.adapter.path,launch);
    if(tty)console.log('本次临时工作区将在退出时清理。');
    const config=await readConfig(join(home,'server.json'));
    await serve(flags.codexHttps?withCodexHttps(config,home):config,flags.noOpen);
  }finally{
    const current=await lstat(directory,{bigint:true}).catch(()=>undefined);
    if(current?.isDirectory()&&current.dev===stat.dev&&current.ino===stat.ino)
      await rm(directory,{recursive:true,force:true});
  }
}

async function main(flags:EntryFlags){
  if(tty&&flags.codexHttps)console.log('本次启动选择 OpenAI HTTPS 流，使用 Codex 自身的登录和默认 OpenAI 地址。');
  if(flags.command==='try')return temporary(flags);
  const profile=await localProfile();
  if(flags.command==='setup'){await setupLocal(profile,flags);return;}
  if(profile.registered&&flags.native)throw new SetupError('已有登记，未切换程序。确认更新时用 rundo setup --refresh --codex-path /绝对路径/codex。');
  if(!profile.registered){
    if(flags.command==='doctor'){
      const files=await installedLaunch(flags.native);
      console.log('已找到本机 Codex 和随包 ACP 适配器。尚未登记，运行 rundo 完成首次设置。');
      if(tty)console.log('本机程序 '+files.native!.path);
      console.log('没有启动服务、读取登录凭据或发送任务。');return;
    }
    if(flags.command==='start')throw new SetupError('尚未登记，请在交互终端运行 rundo 完成首次设置。');
    if(!await setupLocal(profile,flags))return;
  }
  const saved=await readConfig(profile.file);
  const config=applyRuntimeEnvironment(flags.codexHttps?withCodexHttps(saved,profile.home):saved,profile.settings);
  if(flags.command==='doctor'){
    const host=await enrollLocalRuntime(config,'sqlite');
    try{
      if(!host.localExecutionAvailable(host.owner))throw new LocalStartupFailure('AGENT_PATH');
      await inspectPrivateRuntimeDb(host.directory,profile.settings.dbUrl);
      console.log('本机自检通过。登记、工作区、执行程序与 SQLite 路径有效。没有启动 Agent 或检查登录。');
    }finally{host.close();}
    return;
  }
  await serve(config,flags.noOpen,profile.env,profile.settings.dbUrl);
}

export async function runInstalled(args:string[]){
  try{
    if(args.length===2&&args[0]==='up'&&args[1]==='--web')return await runLocalWebCommand({kind:'registered',chat:true});
    if(args.length===2&&args[0]==='doctor'&&args[1]==='--local')return await diagnoseLocalWeb();
    await main(parseEntry(args));
  }catch(error){
    if(error instanceof SetupError){console.error(error.message);process.exitCode=1;}
    else if(error instanceof LocalStartupFailure){
      reportStartup('Rundo',error);
      if(error.code==='AGENT_PATH')console.error('程序可能已更新。请退出旧服务，核对后运行 rundo setup --refresh。');
    }else{
      console.error('Rundo 未能完成操作。请运行 rundo doctor 核对本机环境和目录权限。');process.exitCode=1;
    }
  }
}
