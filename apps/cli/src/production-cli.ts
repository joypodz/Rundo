import {agentCommand} from './commands/agent.ts';
import {pluginCommand} from './commands/plugin.ts';
import {daemonCommand} from './daemon/command.ts';
import {parseRuntimeEnvironment} from '@rundo/protocol/runtime-environment';

const usage=[
  'rundo init [--interactive] | --web-codex <工作区绝对路径> <Codex ACP 绝对路径>',
  'rundo config list | get <键> | set <键> <值 | --stdin> | import <路径 | --stdin> | reset',
  'rundo rollback snapshot|seal|preview <任务 ID> | apply <任务 ID> --confirm <预览校验码>',
  'rundo plugin run <私有配置绝对路径> --trusted-local （从标准输入读取，只有可信插件）',
  'rundo device pair <HTTPS 源> <设备标识> <私有绑定模板> <新配置路径>',
  'rundo daemon tunnel <私有配置文件>',
  'rundo daemon task-submit <请求 ID> （从标准输入读取任务）',
  'rundo up --web （本机 Web） | rundo doctor --local （只读自检）',
  'rundo try --codex [--adapter <入口绝对路径>] （临时本机验收）',
  'rundo up --local | daemon status | daemon task-status <任务 ID> | daemon task-cancel <任务 ID>',
  'rundo agent catalog | plan <name> | auth <name> | add --builtin <name> [--install <manager>]',
  'rundo agent install <name> <manager> | list',
].join('\n');

async function daemonEnvironment():Promise<NodeJS.ProcessEnv>{
  const {loadLocalRuntimeConfig}=await import('@rundo/protocol/runtime-config-file');
  const {env}=await loadLocalRuntimeConfig();
  const current=parseRuntimeEnvironment(env);
  if(current.home&&env.RUNDO_DAEMON_DIR&&current.home!==env.RUNDO_DAEMON_DIR)
    throw Error('运行配置冲突：RUNDO_HOME 与 RUNDO_DAEMON_DIR');
  if(current.port!==undefined&&env.RUNDO_DAEMON_RUNTIME_PORT&&String(current.port)!==env.RUNDO_DAEMON_RUNTIME_PORT)
    throw Error('运行配置冲突：RUNDO_PORT 与 RUNDO_DAEMON_RUNTIME_PORT');
  return {...env,RUNDO_DAEMON_DIR:current.home??env.RUNDO_DAEMON_DIR,
    RUNDO_DAEMON_RUNTIME_PORT:current.port===undefined?env.RUNDO_DAEMON_RUNTIME_PORT:String(current.port)};
}

try{
  const [command,...args]=process.argv.slice(2);
  if(command===undefined||['help','--help','-h'].includes(command))console.log(usage);
  else if(command==='config'){
    const {configCommand}=await import('./commands/config.ts');
    console.log(JSON.stringify(await configCommand(args)));
  }
  else if(command==='rollback'){
    const {gitRollbackCommand}=await import('@rundo/agent-drivers/node/git-rollback');
    console.log(JSON.stringify(gitRollbackCommand(args)));
  }
  else if(command==='agent')console.log(JSON.stringify(await agentCommand(args)));
  else if(command==='plugin')console.log(JSON.stringify(await pluginCommand(args)));
  else if(command==='device'){
    const {devicePairCommand}=await import('./commands/device-pair.ts');
    try{console.log(JSON.stringify(await devicePairCommand(args)));}
    catch{throw Error('设备配对或配置保存未确认。先在 Web 核对是否已有租约，再重新配对。');}
  }
  else if(command==='daemon')console.log(JSON.stringify(await daemonCommand(args,await daemonEnvironment())));
  else if(command==='init'&&args.length===3&&args[0]==='--web-codex'&&args[1]&&args[2]){
    if(!process.env.RUNDO_HOME)throw Error('请先显式设置独立的 RUNDO_HOME');
    const current=await daemonEnvironment();
    const {initWebCodex}=await import('./commands/web-codex-init.ts');
    console.log(JSON.stringify(await initWebCodex(current.RUNDO_DAEMON_DIR,args[1],args[2])));
  }
  else if(command==='init'&&(args.length===0||args.length===1&&args[0]==='--interactive')){
    if(args.length||process.stdin.isTTY&&process.stdout.isTTY){
      const {interactiveInit}=await import('./commands/guided-init.ts');
      console.log(JSON.stringify(await interactiveInit(await daemonEnvironment())));
    }else console.log(JSON.stringify(await daemonCommand(['init'],await daemonEnvironment())));
  }
  else if(command==='try'&&args[0]==='--codex'&&(args.length===1||args.length===3&&args[1]==='--adapter'&&args[2])){
    const {tryLocalCodex}=await import('./commands/try-codex.ts');
    await tryLocalCodex(import.meta.url,args[2]);
  }
  else if(command==='doctor'&&args.length===1&&args[0]==='--local'){
    const {loadLocalWebEntry}=await import('./commands/web-up.ts');
    const {diagnoseLocalWeb}=await loadLocalWebEntry(import.meta.url,true);
    await diagnoseLocalWeb();
  }
  else if(command==='up'&&args.length===1&&args[0]==='--web'){
    const {upLocalWeb}=await import('./commands/web-up.ts');
    await upLocalWeb(import.meta.url);
  }
  else if(command==='up'&&args.length===1&&args[0]==='--local')
    console.log(JSON.stringify(await daemonCommand(['serve'],await daemonEnvironment())));
  else{
    console.error(usage);
    process.exitCode=1;
  }
}catch(error){
  const issue=error instanceof Error&&'issues' in error;
  console.error(issue?'参数格式无效':error instanceof Error?error.message:'Rundo 命令失败');
  process.exitCode=1;
}
