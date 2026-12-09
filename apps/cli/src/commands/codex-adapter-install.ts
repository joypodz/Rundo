import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {lstat,mkdir,mkdtemp,readFile,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {basename,delimiter,dirname,isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline/promises';

export const codexAcpPackage='@agentclientprotocol/codex-acp';
export const adapterInstallHelp='npm install --prefix "$HOME/.rundo-adapters/codex" --save-exact @agentclientprotocol/codex-acp';
export const missingAdapter=()=>Error('未找到 Codex ACP 适配器。请在交互终端运行 npm run try:codex 确认安装，或先运行 '+adapterInstallHelp+'。');

export async function trustedAdapterAncestors(path:string){
  const uid=process.getuid?.();
  if(uid===undefined)return false;
  for(let dir=path;;dir=dirname(dir)){
    const stat=await lstat(dir);
    if(!stat.isDirectory()||stat.uid!==0&&stat.uid!==uid||
      ((stat.mode&0o022)!==0&&!(stat.uid===0&&(stat.mode&0o1000)!==0)))return false;
    if(dirname(dir)===dir)return true;
  }
}
const code=(error:unknown)=>error instanceof Error&&'code' in error?error.code:undefined;

async function trustedNpm(){
  const node=await realpath(process.execPath),locator=process.env.npm_execpath??join(dirname(node),'npm');
  if(!isAbsolute(locator))throw Error('未找到可信的 npm，请从终端运行 npm run try:codex');
  const entry=await realpath(locator);
  if(basename(entry)!=='npm-cli.js'||!await trustedAdapterAncestors(dirname(entry)))
    throw Error('未找到可信的 npm，请从终端运行 npm run try:codex');
  const stat=await lstat(entry,{bigint:true});
  const manifest=join(dirname(dirname(entry)),'package.json'),metadata=await lstat(manifest);
  if(!stat.isFile()||(stat.mode&0o022n)!==0n||!metadata.isFile()||(metadata.mode&0o022)!==0||metadata.size>64_000||
    JSON.parse(await readFile(manifest,'utf8')).name!=='npm')throw Error('未找到可信的 npm 安装入口');
  return {node,entry,identity:[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':')};
}

export function adapterInstallArgv(prefix:string){
  return ['install','--prefix',prefix,'--save-exact','--ignore-scripts','--no-audit','--no-fund',
    '--registry=https://registry.npmjs.org/','--fetch-retries=0',codexAcpPackage] as const;
}
type Installer=Readonly<{
  run(directory:string,args:readonly string[]):Promise<void>;
  validate(directory:string):Promise<boolean>;
}>;

export async function installPrivateCodexAdapter(home:string,installer:Installer){
  const physical=await realpath(home);
  if(physical===dirname(physical)||!await trustedAdapterAncestors(physical))throw Error('用户目录不可安全写入适配器');
  const parent=join(physical,'.rundo-adapters');
  try{await mkdir(parent,{mode:0o700});}catch(error){if(code(error)!=='EEXIST')throw error;}
  if(await realpath(parent)!==parent||!await trustedAdapterAncestors(parent))throw Error('适配器安装目录不可安全使用');
  const target=join(parent,'codex'),lock=join(parent,'.codex-install-lock');
  try{await mkdir(lock,{mode:0o700});}catch{throw Error('适配器安装目录正在使用；未修改已有安装');}
  let stage:string|undefined;
  try{
    try{await lstat(target);throw Error('用户目录已有 Codex 适配器文件；没有覆盖，请核对原安装或使用 --adapter。');}
    catch(error){if(code(error)!=='ENOENT')throw error;}
    stage=await mkdtemp(join(parent,'.codex-install-'));
    await writeFile(join(stage,'package.json'),'{"private":true}\n',{flag:'wx',mode:0o600});
    await installer.run(stage,adapterInstallArgv(stage));
    if(!await installer.validate(stage))throw Error('npm 未产生可用的 Codex ACP 入口；没有启用验收');
    try{await lstat(target);throw Error('安装期间目标目录已出现；没有覆盖');}
    catch(error){if(code(error)!=='ENOENT')throw error;}
    await rename(stage,target);
  }finally{
    if(stage)await rm(stage,{recursive:true,force:true});
    await rm(lock,{recursive:true,force:true});
  }
}

type InstallPort=Readonly<{confirm():Promise<boolean>;install():Promise<void>;find():Promise<string|undefined>}>;

/** Nothing is installed before this terminal's affirmative answer. */
export async function selectCodexAdapter(explicit:string|undefined,port:InstallPort){
  if(explicit!==undefined)return explicit;
  const existing=await port.find();
  if(existing)return existing;
  if(!await port.confirm())return undefined;
  await port.install();
  const installed=await port.find();
  if(!installed)throw Error('安装完成但未核对到可用的 Codex ACP 入口');
  return installed;
}

export async function offerCodexAdapterInstall(validate:(directory:string)=>Promise<boolean>){
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw missingAdapter();
  const before=await trustedNpm();
  const tty=createInterface({input:process.stdin,output:process.stdout});
  let answer:string;
  try{
    answer=await tty.question('需要从 npm 官方公共仓库安装 '+codexAcpPackage+
      ' 到 ~/.rundo-adapters/codex。不会运行安装脚本、登录或修改全局 PATH。安装并继续验收？[y/N] ');
  }finally{tty.close();}
  if(!/^(?:y|yes)$/i.test(answer.trim()))return;
  const current=await trustedNpm();
  if(current.node!==before.node||current.entry!==before.entry||current.identity!==before.identity)
    throw Error('确认后 npm 入口发生变化；没有安装');
  const home=await realpath(homedir());
  return ()=>installPrivateCodexAdapter(home,{
    async run(directory,args){
      const path=[dirname(current.node),'/usr/bin','/bin'].join(delimiter);
      const child=spawn(current.node,[current.entry,...args],{cwd:directory,shell:false,stdio:'inherit',
        env:{HOME:home,PATH:path,LANG:'C.UTF-8',NPM_CONFIG_USERCONFIG:'/dev/null',NPM_CONFIG_GLOBALCONFIG:'/dev/null'},
        signal:AbortSignal.timeout(90_000)});
      const [exit]=await once(child,'close').catch(()=>[]);
      if(exit!==0)throw Error('Codex ACP 安装未完成。请检查能否访问 npm 官方公共仓库；原有配置未改动。');
    },
    validate,
  });
}
