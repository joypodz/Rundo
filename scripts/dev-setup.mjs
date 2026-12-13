import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

// The only development command allowed to install. npm can run the pinned
// JavaScript distribution even on hosts without a matching standalone pnpm.
const root=fileURLToPath(new URL('../',import.meta.url));
const {packageManager}=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
if(!/^pnpm@\d+\.\d+\.\d+$/.test(packageManager))throw Error('请在 package.json 锁定 pnpm 版本。');
const current=process.env.npm_config_user_agent?.split(' ')[0]===packageManager.replace('@','/');
const install=['install','--frozen-lockfile'];
if(!current)console.log('通过 npm 临时运行 '+packageManager+'，不会替换全局版本。');
const result=spawnSync(current?'pnpm':'npm',current?install:
  ['exec','--yes','--ignore-scripts','--package='+packageManager,'--','pnpm',...install],
  {cwd:root,shell:false,stdio:'inherit'});
if(result.status!==0){
  console.error('依赖未能按锁文件安装。请检查 Node、npm 和网络后重试。');
  process.exitCode=result.status??1;
}else await import('./dev.mjs');
