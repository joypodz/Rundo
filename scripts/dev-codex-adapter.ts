import {constants} from 'node:fs';
import {access,lstat,readFile,realpath} from 'node:fs/promises';
import {delimiter,dirname,isAbsolute,join,resolve,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {codexAcpPackage} from '../apps/cli/src/commands/codex-adapter-install.ts';
import {trustedLocalDirectory} from '../packages/protocol/src/local/paths.ts';
import {verifiedAdapterEntry,findInstalledCodexAdapter} from '../apps/cli/src/commands/try-codex.ts';

const sourceRoot=fileURLToPath(new URL('..',import.meta.url));
export class WorkspaceAdapterError extends Error{
  constructor(){super('项目内的 Codex ACP 安装不完整、版本不符或未通过文件检查。请在项目根目录运行 pnpm install --frozen-lockfile 后重试；没有改用旧的私有安装。');}
}
async function optionalStat(path:string){
  try{return await lstat(path);}catch(e){if(e instanceof Error&&'code' in e&&e.code==='ENOENT')return;throw e;}
}
/** Only the source launcher's own bin directory opts into workspace-first discovery.
 * Never execute its shell shim, or derive the project root from PATH or the current directory. */
export async function resolveDevCodexAdapter(path:string,home:string,root=sourceRoot){
  const modules=join(root,'node_modules'),bin=join(modules,'.bin');
  if(path.split(delimiter).some(p=>isAbsolute(p)&&resolve(p)===bin)){
    try{
      const pkg=join(modules,...codexAcpPackage.split('/')),shim=join(bin,'codex-acp');
      const [pkgStat,shimStat]=await Promise.all([optionalStat(pkg),optionalStat(shim)]);
      if(pkgStat||shimStat){
        const check=()=>new WorkspaceAdapterError();
        if(!pkgStat||!shimStat||await realpath(bin)!==bin||!await trustedLocalDirectory(bin))throw check();
        const manifestFile=join(root,'package.json'),meta=await lstat(manifestFile);
        if(!meta.isFile()||(meta.mode&0o022)!==0||(meta.uid!==0&&meta.uid!==process.getuid?.())||meta.size>128_000)throw check();
        const ver=JSON.parse(await readFile(manifestFile,'utf8'))?.devDependencies?.[codexAcpPackage];
        if(typeof ver!=='string'||!/^\d+\.\d+\.\d+$/.test(ver))throw check();
        const installed=await realpath(pkg);
        // Standard pnpm isolated virtual store (or a real, hoisted directory), not an external redirect.
        if(installed!==pkg&&!installed.startsWith(join(modules,'.pnpm')+sep))throw check();
        const entry=await verifiedAdapterEntry(pkg,ver);
        if(!entry)throw check();
        if(shimStat.isSymbolicLink()){if(await realpath(shim)!==entry)throw check();}
        else if(!shimStat.isFile()||(shimStat.mode&0o022)!==0||(shimStat.uid!==process.getuid?.()&&shimStat.uid!==0))throw check();
        await access(shim,constants.X_OK);
        return {entry,source:'workspace' as const,version:ver};
      }
    }catch{throw new WorkspaceAdapterError();}
  }
  const entry=await findInstalledCodexAdapter(path,home);
  return entry?{entry,source:'legacy' as const}:undefined;
}
