import {lstat,realpath} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const missing=()=>Error('Web 启动需要已安装依赖的 Rundo 源码目录；请在该目录运行 npm run dev:local');

/** Locate the server next to this built CLI, never via the working directory or an environment module path. */
export async function loadLocalWebEntry(entryUrl:string,allowSource=false){
  if(!['darwin','linux'].includes(process.platform))throw Error('本机 Web 入口目前支持 macOS 和 Linux');
  const entry=await realpath(fileURLToPath(entryUrl));
  const repository=resolve(dirname(entry),'../../..');
  if(join(repository,'apps','cli','dist','rundo.mjs')!==entry&&
    !(allowSource&&join(repository,'apps','cli','src','production-cli.ts')===entry))throw missing();
  const command=join(repository,'apps','server','src','runtime','local-command.ts');
  const canonical=await realpath(command).catch(()=>undefined);
  if(canonical!==command||!(await lstat(command)).isFile())throw missing();
  // Load the same production command as the direct source entry, in this process
  // so Ctrl+C/SIGTERM shut down the existing listener and worker, without a supervisor.
  const commandUrl=pathToFileURL(command).href;
  return import(commandUrl);
}

export async function upLocalWeb(entryUrl:string){
  const {runLocalWebCommand}=await loadLocalWebEntry(entryUrl,true);
  await runLocalWebCommand({kind:'registered',chat:true});
}
