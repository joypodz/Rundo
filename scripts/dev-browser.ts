import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {lstat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli=new URL('../apps/cli/src/production-cli.ts',import.meta.url);
const path=fileURLToPath(cli);
const registeredOverrides=['RUNDO_HOME','RUNDO_DAEMON_DIR','RUNDO_DB_URL','RUNDO_REDIS_URL','REDIS_URL',
  'RUNDO_STATEBUS_NAMESPACE','RUNDO_PORT','RUNDO_PLUGINS_DIR'] as const;

async function registeredDev(){
  if(registeredOverrides.some(key=>process.env[key]!==undefined))return true;
  const directory=join(homedir(),'.rundo');
  try{
    const dir=await lstat(directory);
    if(!dir.isDirectory())return true;
  }catch(error){
    if(error instanceof Error&&'code' in error&&error.code==='ENOENT')return false;
    return true;
  }
  // Only fall back on an absent default registration. Broken, unreadable or
  // explicitly selected configuration must report its normal diagnostic instead.
  try{await lstat(join(directory,'server.json'));return true;}
  catch(error){return !(error instanceof Error&&'code' in error&&error.code==='ENOENT');}
}

async function run(){
  const args=process.argv.slice(2);
  const explicit=args.length===2&&args[0]==='--adapter'&&args[1]?args[1]:undefined;
  if(args.length&&!explicit)throw Error('用法：npm run dev [-- --adapter <Codex ACP 入口的绝对路径>]');
  if(explicit||!await registeredDev()){
    if(process.stdout.isTTY)console.log('正在准备临时 Codex 浏览器验收，不读取或写入已有服务端登记。');
    const {tryLocalCodex}=await import('../apps/cli/src/commands/try-codex.ts');
    await tryLocalCodex(cli.href,explicit);
    return;
  }
  // The watcher owns its subprocess. Forward service shutdown to that watcher,
  // while avoiding duplicate Ctrl+C signals to both this wrapper and the child.
  const watcher=spawn(process.execPath,['--watch','--watch-preserve-output','--watch-kill-signal=SIGTERM',path,'up','--web'],
    {stdio:'inherit',detached:process.platform!=='win32'});
  const stop=()=>{if(watcher.exitCode===null&&watcher.signalCode===null)watcher.kill('SIGTERM');};
  process.on('SIGINT',stop);process.on('SIGTERM',stop);
  try{
    const [code,signal]=await once(watcher,'close');
    process.exitCode=typeof code==='number'?code:signal==='SIGTERM'||signal==='SIGINT'?0:1;
  }finally{process.off('SIGINT',stop);process.off('SIGTERM',stop);}
}

try{await run();}
catch(error){
  process.exitCode=1;
  console.error(error instanceof Error?error.message:'无法启动浏览器开发入口。可运行 npm run doctor:local 检查。');
}
