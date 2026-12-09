import {lstat,mkdir,mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,dirname,isAbsolute,join,relative,sep} from 'node:path';
import {initWebCodex} from './web-codex-init.ts';
import {loadLocalWebEntry} from './web-up.ts';

const packageSuffix=['node_modules','@agentclientprotocol','codex-acp'].join(sep);

async function trustedAncestors(path:string){
  const uid=process.getuid?.();
  if(uid===undefined)return false;
  for(let dir=path;;dir=dirname(dir)){
    const stat=await lstat(dir);
    if(!stat.isDirectory()||stat.uid!==0&&stat.uid!==uid||
      ((stat.mode&0o022)!==0&&!(stat.uid===0&&(stat.mode&0o1000)!==0)))return false;
    if(dirname(dir)===dir)return true;
  }
}

export async function findInstalledCodexAdapter(path=process.env.PATH??''){
  for(const dir of path.split(delimiter).slice(0,64)){
    if(!isAbsolute(dir)||/[\x00-\x1f\x7f]/.test(dir))continue;
    try{
      const physical=await realpath(dir);
      if(!await trustedAncestors(physical))continue;
      const entry=await realpath(join(physical,'codex-acp'));
      for(let base=dirname(entry);base!==dirname(base);base=dirname(base)){
        if(!base.endsWith(sep+packageSuffix))continue;
        if(!await trustedAncestors(dirname(entry)))break;
        const file=join(base,'package.json'),stat=await lstat(file);
        if(!stat.isFile()||(stat.mode&0o022)!==0||stat.size>32_768)break;
        const manifest=JSON.parse(await readFile(file,'utf8')) as {name?:string;bin?:{'codex-acp'?:string}};
        const expected=manifest.bin?.['codex-acp'];
        if(manifest.name==='@agentclientprotocol/codex-acp'&&typeof expected==='string'&&
          expected.replace(/^\.\//,'')===relative(base,entry))return entry;
        break;
      }
    }catch{/* An invalid or missing installation is not a fallback executable. */}
  }
}

export async function tryLocalCodex(entryUrl:string,argument?:string){
  const adapter=argument??await findInstalledCodexAdapter();
  if(!adapter)throw Error('未找到已安装的 Codex ACP。可运行 npm install -g @agentclientprotocol/codex-acp，或传入 --adapter <已安装入口绝对路径>。');
  const {runLocalAcceptance}=await loadLocalWebEntry(entryUrl,true);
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
