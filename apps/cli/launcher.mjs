#!/usr/bin/env node
import {readFile} from 'node:fs/promises';

const args=process.argv.slice(2),first=args[0];
const [major,minor]=process.versions.node.split('.').map(Number);
const usage=[
  'Rundo · 本机 Agent',
  '',
  '  rundo                       首次引导，之后直接打开浏览器',
  '  rundo --no-open             在本机终端显示一次性链接',
  '  rundo --codex-https         本次使用 OpenAI HTTPS 流，适用于 WebSocket 反复重连',
  '  rundo doctor                检查安装和登记，不登录或运行 Agent',
  '  rundo setup                 只登记，不启动',
  '  rundo setup --refresh       更新本机程序，保留工作区与账本',
  '  rundo start [--no-open]     启动已登记的本机服务',
  '  rundo try --codex           使用临时空工作区，退出清理',
  '',
  '首次可用 rundo setup --workspace /绝对路径 选择已有目录。',
  '要指定程序可加 --codex-path /绝对路径/codex。',
  '高级命令见 rundo help admin。版本号用 rundo --version。',
].join('\n');

if(major<24||major===24&&minor<4||!['linux','darwin'].includes(process.platform)){
  console.error('请在 macOS 或 Linux 上使用 Node.js 24.4 或更高版本。');process.exitCode=1;
}else if(args.length===1&&['--version','-v'].includes(first)){
  console.log(JSON.parse(await readFile(new URL('./package.json',import.meta.url),'utf8')).version);
}else if(args.length===2&&['setup','doctor','start','try'].includes(first)&&['--help','-h'].includes(args[1])||
  args.length===1&&['--help','-h','help'].includes(first)||!args.length&&(!process.stdin.isTTY||!process.stdout.isTTY)){
  console.log(usage);
}else if(first==='help'&&args.length===2&&args[1]==='admin'){
  process.argv.splice(2,2,'--help');
  await import('./management.mjs');
}else if(!args.length||first.startsWith('-')||['setup','start','try','doctor'].includes(first)||first==='up'&&args[1]==='--web'){
  const {runInstalled}=await import('./application.mjs');
  await runInstalled(args);
}else if(['agent','daemon','plugin','device','config','init','rollback','up'].includes(first)){
  await import('./management.mjs');
}else{
  console.error(usage);process.exitCode=1;
}
