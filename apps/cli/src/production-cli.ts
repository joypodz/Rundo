import {agentCommand} from './commands/agent.ts';
import {pluginCommand} from './commands/plugin.ts';
import {daemonCommand} from './daemon/command.ts';

const usage=[
  'rundo init [--interactive]',
  'rundo plugin run <私有配置绝对路径> --trusted-local （从标准输入读取，只有可信插件）',
  'rundo device pair <HTTPS 源> <设备标识> <私有绑定模板> <新配置路径>',
  'rundo daemon tunnel <私有配置文件>',
  'rundo daemon task-submit <请求 ID> （从标准输入读取任务）',
  'rundo up --local | daemon status | daemon task-status <任务 ID> | daemon task-cancel <任务 ID>',
  'rundo agent catalog | plan <name> | auth <name> | add --builtin <name> [--install <manager>]',
  'rundo agent install <name> <manager> | list',
].join('\n');

try{
  const [command,...args]=process.argv.slice(2);
  if(command===undefined||['help','--help','-h'].includes(command))console.log(usage);
  else if(command==='agent')console.log(JSON.stringify(await agentCommand(args)));
  else if(command==='plugin')console.log(JSON.stringify(await pluginCommand(args)));
  else if(command==='device'){
    const {devicePairCommand}=await import('./commands/device-pair.ts');
    try{console.log(JSON.stringify(await devicePairCommand(args)));}
    catch{throw Error('设备配对或配置保存未确认。先在 Web 核对是否已有租约，再重新配对。');}
  }
  else if(command==='daemon')console.log(JSON.stringify(await daemonCommand(args)));
  else if(command==='init'&&(args.length===0||args.length===1&&args[0]==='--interactive')){
    if(args.length||process.stdin.isTTY&&process.stdout.isTTY){
      const {interactiveInit}=await import('./commands/guided-init.ts');
      console.log(JSON.stringify(await interactiveInit()));
    }else console.log(JSON.stringify(await daemonCommand(['init'])));
  }
  else if(command==='up'&&args.length===1&&args[0]==='--local')
    console.log(JSON.stringify(await daemonCommand(['serve'])));
  else{
    console.error(usage);
    process.exitCode=1;
  }
}catch(error){
  const issue=error instanceof Error&&'issues' in error;
  console.error(issue?'参数格式无效':error instanceof Error?error.message:'Rundo 命令失败');
  process.exitCode=1;
}
