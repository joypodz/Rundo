import {lstat,mkdir,mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {delimiter,dirname,isAbsolute,join,sep} from 'node:path';
import {initWebCodex} from '@rundo/protocol/local-codex';
import {loadLocalWebEntry} from './web-up.ts';
import {codexAcpPackage,offerCodexAdapterInstall,selectCodexAdapter} from './codex-adapter-install.ts';
import {trustedLocalDirectory} from '@rundo/protocol/local-paths';

const packageSuffix=['node_modules','@agentclientprotocol','codex-acp'].join(sep);

export async function verifiedAdapterEntry(candidate:string,requiredVersion?:string){
  try{
    const base=await realpath(candidate);
    if(!base.endsWith(sep+packageSuffix)||!await trustedLocalDirectory(base))return;
    const file=join(base,'package.json'),manifestStat=await lstat(file);
    if(!manifestStat.isFile()||(manifestStat.mode&0o022)!==0||manifestStat.size>32_768||
      (requiredVersion!==undefined&&manifestStat.uid!==0&&manifestStat.uid!==process.getuid?.()))return;
    const manifest=JSON.parse(await readFile(file,'utf8')) as {name?:string;version?:string;bin?:{'codex-acp'?:string}};
    if(manifest.name!==codexAcpPackage||(requiredVersion!==undefined&&manifest.version!==requiredVersion)||typeof manifest.bin?.['codex-acp']!=='string')return;
    const declared=manifest.bin['codex-acp'].replace(/^\.\//,'');
    if(!/^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:mjs|js|cjs)$/.test(declared)||
      declared.split('/').some(p=>p==='.'||p==='..'))return;
    const entry=join(base,declared),stat=await lstat(entry);
    if(!stat.isFile()||(stat.mode&0o022)!==0||await realpath(entry)!==entry||!await trustedLocalDirectory(dirname(entry)))return;
    return entry;
  }catch{return;}
}

export async function findInstalledCodexAdapter(path=process.env.PATH??'',home=homedir()){
  // pnpm's executable shim can be a shell wrapper. Run only the verified
  // declaration in the actual package, never that wrapper.
  if(isAbsolute(home)){
    const installed=await verifiedAdapterEntry(join(home,'.rundo-adapters','codex',packageSuffix));
    if(installed)return installed;
  }
  for(const dir of path.split(delimiter).slice(0,64)){
    if(!isAbsolute(dir)||/[\x00-\x1f\x7f]/.test(dir))continue;
    try{
      const physical=await realpath(dir);
      if(!await trustedLocalDirectory(physical))continue;
      const adjacent=physical.endsWith(sep+'.bin')?await verifiedAdapterEntry(join(dirname(physical),'@agentclientprotocol','codex-acp')):undefined;
      if(adjacent)return adjacent;
      const entry=await realpath(join(physical,'codex-acp'));
      for(let base=dirname(entry);base!==dirname(base);base=dirname(base)){
        if(!base.endsWith(sep+packageSuffix))continue;
        if(await verifiedAdapterEntry(base)===entry)return entry;
        break;
      }
    }catch{/* An invalid or missing installation is not a fallback executable. */}
  }
}

export async function resolveLocalCodexAdapter(argument?:string){
  let install:(()=>Promise<void>)|undefined;
  return selectCodexAdapter(argument,{
    find:()=>findInstalledCodexAdapter(),
    async confirm(){
      install=await offerCodexAdapterInstall(async directory=>Boolean(
        await verifiedAdapterEntry(join(directory,packageSuffix))));
      return Boolean(install);
    },
    async install(){if(!install)throw Error('安装尚未得到确认');await install();},
  });
}

export async function tryLocalCodex(entryUrl:string,argument?:string){
  const {runLocalAcceptance}=await loadLocalWebEntry(entryUrl,true);
  const adapter=await resolveLocalCodexAdapter(argument);
  if(!adapter){console.log('未安装 Codex ACP，未启动验收。');return;}
  const directory=await realpath(await mkdtemp(join(tmpdir(),'rundo-codex-acceptance-')));
  const original=await lstat(directory,{bigint:true});
  try{
    const home=join(directory,'state'),workspace=join(directory,'workspace');
    await mkdir(workspace,{mode:0o700});
    await initWebCodex(home,workspace,adapter);
    await runLocalAcceptance(join(home,'server.json'));
  }finally{
    // Only remove the directory made for this invocation; never look up or
    // remove the user's RUNDO_HOME or the adapter's own credentials.
    const current=await lstat(directory,{bigint:true}).catch(()=>undefined);
    if(current?.isDirectory()&&current.dev===original.dev&&current.ino===original.ino)
      await rm(directory,{recursive:true,force:true});
  }
}
