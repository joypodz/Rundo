import {constants} from 'node:fs';
import {access,link,lstat,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {delimiter,dirname,isAbsolute,join,parse} from 'node:path';
import {type CodexLaunch} from '@rundo/agent-drivers/node/codex-launch';
import {initLocalToken} from '@rundo/protocol/local-token';

const physicalPath=(path:string)=>
  isAbsolute(path)&&path!==parse(path).root&&Buffer.byteLength(path)<=1024&&!/[\x00-\x1f\x7f]/.test(path);
const error=()=>Error('请提供独立的 RUNDO_HOME、已存在的工作区及可信的 Codex ACP npm 入口');
const code=(x:unknown)=>x instanceof Error&&'code' in x?x.code:undefined;

/** Prepare the local Web registration without installing, authenticating or launching an Agent. */
export async function initWebCodex(home:string|undefined,workspacePath:string,adapterPath:string,codexLaunch?:CodexLaunch){
  if(!home||!physicalPath(home)||!physicalPath(workspacePath)||!physicalPath(adapterPath)||
    !['linux','darwin'].includes(process.platform))throw error();
  const [workspace,adapter,executable]=await Promise.all([
    realpath(workspacePath),realpath(adapterPath),realpath(process.execPath),
  ]);
  if(!physicalPath(workspace)||!physicalPath(adapter)||!physicalPath(executable)||!/[.](?:m?js|cjs)$/.test(adapter))
    throw error();
  const [root,entry,node]=await Promise.all([lstat(workspace),lstat(adapter),lstat(executable)]);
  if(!root.isDirectory()||!entry.isFile()||!node.isFile()||((entry.mode|node.mode)&0o022)!==0)throw error();
  await Promise.all([access(adapter,constants.R_OK),access(executable,constants.X_OK)]);
  const searchPath=[...new Set(await Promise.all([dirname(executable),'/usr/bin','/bin'].map(path=>realpath(path))))];
  for(const path of searchPath){
    const stat=await lstat(path);
    if(!physicalPath(path)||path.includes(delimiter)||!stat.isDirectory()||(stat.mode&0o022)!==0)
      throw Error('Node 与系统工具目录不能允许组用户或其他用户写入');
  }
  const target=join(home,'server.json');
  try{await lstat(target);throw Error('server.json 已存在；没有覆盖');}
  catch(cause){if(code(cause)!=='ENOENT')throw cause;}
  await initLocalToken(home);
  const temporary=await mkdtemp(join(home,'.web-config-'));
  try{
    const source=join(temporary,'server.json');
    await writeFile(source,JSON.stringify({
      directory:home,owner:'local-owner',tenant:'local',port:0,
      agent:{label:'Codex',workspace:'local-codex',root:workspace,executable,args:[adapter],searchPath,...(codexLaunch?{codexLaunch}:{})},
    },null,2)+'\n',{mode:0o600,flag:'wx'});
    // Atomic publication also rules out two competing initializers replacing each other.
    try{await link(source,target);}catch(cause){
      if(code(cause)==='EEXIST')throw Error('server.json 已存在；没有覆盖');
      throw cause;
    }
  }finally{await rm(temporary,{recursive:true,force:true});}
  return {ready:true,config:'server.json',agent:'codex',started:false};
}
