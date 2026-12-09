import {lstat,mkdir,mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {delimiter,dirname,isAbsolute,join,relative,sep} from 'node:path';
import {initWebCodex} from './web-codex-init.ts';
import {loadLocalWebEntry} from './web-up.ts';
import {codexAcpPackage,offerCodexAdapterInstall,selectCodexAdapter,trustedAdapterAncestors} from './codex-adapter-install.ts';

const packageSuffix=['node_modules','@agentclientprotocol','codex-acp'].join(sep);

export async function findInstalledCodexAdapter(path=process.env.PATH??'',home=homedir()){
  // A stable user-local npm prefix avoids sudo, a global install, or a PATH edit.
  // It follows the same manifest/ownership checks as a bin found on PATH.
  const dirs=[...(isAbsolute(home)?[join(home,'.rundo-adapters','codex','node_modules','.bin')]:[]),
    ...path.split(delimiter).slice(0,64)];
  for(const dir of dirs){
    if(!isAbsolute(dir)||/[\x00-\x1f\x7f]/.test(dir))continue;
    try{
      const physical=await realpath(dir);
      if(!await trustedAdapterAncestors(physical))continue;
      const entry=await realpath(join(physical,'codex-acp'));
      for(let base=dirname(entry);base!==dirname(base);base=dirname(base)){
        if(!base.endsWith(sep+packageSuffix))continue;
        if(!await trustedAdapterAncestors(dirname(entry)))break;
        const file=join(base,'package.json'),stat=await lstat(file);
        if(!stat.isFile()||(stat.mode&0o022)!==0||stat.size>32_768)break;
        const manifest=JSON.parse(await readFile(file,'utf8')) as {name?:string;bin?:{'codex-acp'?:string}};
        const expected=manifest.bin?.['codex-acp'];
        if(manifest.name===codexAcpPackage&&typeof expected==='string'&&
          expected.replace(/^\.\//,'')===relative(base,entry))return entry;
        break;
      }
    }catch{/* An invalid or missing installation is not a fallback executable. */}
  }
}

export async function tryLocalCodex(entryUrl:string,argument?:string){
  const {runLocalAcceptance}=await loadLocalWebEntry(entryUrl,true);
  let install:(()=>Promise<void>)|undefined;
  const adapter=await selectCodexAdapter(argument,{
    find:()=>findInstalledCodexAdapter(),
    async confirm(){
      install=await offerCodexAdapterInstall(async directory=>Boolean(
        await findInstalledCodexAdapter(join(directory,'node_modules','.bin'),'')));
      return Boolean(install);
    },
    async install(){if(!install)throw Error('安装尚未得到确认');await install();},
  });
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
