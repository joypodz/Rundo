import {realpathSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {homedir} from 'node:os';
import {dirname,isAbsolute,join,normalize,parse} from 'node:path';
import {lstat,mkdir,mkdtemp,readFile,realpath,rename,rm,rmdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline/promises';
import {pinCodexFile,CodexPathError,type CodexLaunch} from '@rundo/agent-drivers/node/codex-launch';
import {readLocalToken} from '@rundo/protocol/local-token';
import {loadLocalRuntimeConfig} from '@rundo/protocol/runtime-config-file';
import {parseRuntimeEnvironment} from '@rundo/protocol/runtime-environment';
import {readConfig} from '../runtime/config-file.ts';
import {errorCode,LocalStartupFailure,startupStep} from '../runtime/startup-error.ts';
import {trustedLocalDirectory} from '@rundo/protocol/local-paths';
import {locateNativeCodex} from './native-codex.ts';
import {initWebCodex,webCodexRegistration} from '@rundo/protocol/local-codex';

export class SetupError extends Error{}
export type EntryFlags=Readonly<{
  command:'open'|'setup'|'start'|'doctor'|'try';
  workspace?:string;native?:string;adapter?:string;refresh:boolean;noOpen:boolean;codexHttps:boolean;
}>;
const usage=()=>new SetupError('命令或选项无效。运行 rundo --help 查看用法。');
const pathOk=(v:unknown):v is string=>typeof v==='string'&&isAbsolute(v)&&v===normalize(v)&&
  v!==parse(v).root&&!/[\x00-\x1f\x7f]/.test(v)&&Buffer.byteLength(v)<=1024;

export function parseEntry(args:readonly string[]):EntryFlags{
  const flags=[...args];
  const command=flags[0]&&!flags[0].startsWith('-')?flags.shift():'open';
  if(command!=='open'&&command!=='doctor'&&command!=='setup'&&command!=='start'&&command!=='try')throw usage();
  if(command==='try'&&flags.shift()!=='--codex')throw usage();
  let workspace:string|undefined,native:string|undefined,adapter:string|undefined,refresh=false,noOpen=false,codexHttps=false;
  while(flags.length){
    const key=flags.shift();
    if(key==='--refresh'&&!refresh&&command==='setup'){refresh=true;continue;}
    if(key==='--no-open'&&!noOpen&&['open','start','try'].includes(command)){noOpen=true;continue;}
    if(key==='--codex-https'&&!codexHttps&&['open','start','try'].includes(command)){codexHttps=true;continue;}
    const value=flags.shift();
    if(!pathOk(value))throw usage();
    if(key==='--workspace'&&!workspace&&command==='setup')workspace=value;
    else if(key==='--codex-path'&&!native&&command!=='start')native=value;
    else if(key==='--adapter'&&!adapter&&command==='try')adapter=value;
    else throw usage();
  }
  if(refresh&&workspace||adapter&&(native||codexHttps))throw usage();
  return {command,workspace,native,adapter,refresh,noOpen,codexHttps};
}

export async function localProfile(){
  return startupStep('ENVIRONMENT',async()=>{
    const {env}=await loadLocalRuntimeConfig();
    const settings=parseRuntimeEnvironment(env);
    if(settings.redisUrl!==undefined||env.RUNDO_STATEBUS_NAMESPACE!==undefined)throw new LocalStartupFailure('REDIS_LOCAL');
    const home=settings.home??env.RUNDO_DAEMON_DIR??join(homedir(),'.rundo');
    if(!pathOk(home)||await realpath(dirname(home))!==dirname(home)||!await trustedLocalDirectory(dirname(home)))throw usage();
    const dir=await lstat(home).catch(error=>{if(errorCode(error)!=='ENOENT')throw error;});
    if(dir&&(!dir.isDirectory()||dir.uid!==process.getuid?.()||(dir.mode&0o077)!==0))throw usage();
    const file=join(home,'server.json');
    const registered=Boolean(await lstat(file).catch(error=>{if(errorCode(error)!=='ENOENT')throw error;}));
    return {home,file,registered,env,settings};
  });
}

// Defined from the frozen installation at pack time. Even if npm moves the package,
// a changed bridge cannot be accepted implicitly by a previous enrolment.
declare const RUNDO_BRIDGE_SHA256:string;
export async function installedLaunch(native?:string,adapter?:string):Promise<CodexLaunch>{
  try{
    if(adapter)return {adapter:pinCodexFile(adapter,'adapter')};
    const bridge=fileURLToPath(new URL('./codex-acp.mjs',import.meta.url));
    const pinned=pinCodexFile(bridge,'adapter');
    if(pinned.path!==bridge||createHash('sha256').update(await readFile(bridge)).digest('hex')!==RUNDO_BRIDGE_SHA256)
      throw new SetupError('安装包内的 ACP 适配器校验失败。请重新安装可信的 Rundo 包。');
    const path=native??await locateNativeCodex().catch(error=>{
      throw new SetupError(error.message+'\n安装说明 https://developers.openai.com/codex/cli/\n安装并登录后，重新运行 rundo。');
    });
    return {adapter:pinned,native:pinCodexFile(path,'native')};
  }catch(error){
    if(error instanceof SetupError)throw error;
    if(error instanceof CodexPathError)throw new SetupError('无法信任 Codex 或 ACP 入口。'+error.message+'。可用 rundo setup --codex-path /绝对路径/codex 指定。');
    throw new SetupError('未找到有效的安装包适配器。请重新安装可信的 Rundo 包。');
  }
}

async function confirm(prompt:string){
  const input=createInterface({input:process.stdin,output:process.stdout});
  const end=new AbortController();
  input.once('close',()=>end.abort());input.once('SIGINT',()=>end.abort());
  try{
    const answer=await input.question(prompt+' [y/N] ',{signal:end.signal});
    return /^(y|yes|是)$/i.test(answer.trim());
  }catch{return false;}
  finally{input.close();}
}

type Registration=Awaited<ReturnType<typeof webCodexRegistration>>;

/** Refresh only the exact simple wizard schema. Manual registrations, additional
 * agents, workspace, tenant, policy and user-edited arguments are never rewritten. */
export function refreshable(value:unknown,home:string):value is Registration{
  const previous=value as Registration|undefined,agent=previous?.agent,pins=agent?.codexLaunch;
  if(!agent||!pins?.native||!pins.adapter||!pathOk(agent.root)||!pathOk(agent.executable)||
    !pathOk(pins.adapter.path)||!pathOk(pins.native.path)||!Array.isArray(agent.searchPath)||
    !isDeepStrictEqual(agent.searchPath,[...new Set([dirname(agent.executable),realpathSync('/usr/bin'),realpathSync('/bin')])])||![pins.adapter,pins.native].every(p=>/^[a-f0-9]{64}$/.test(p.revision)&&Object.keys(p).length===2))return false;
  return isDeepStrictEqual(previous,{
    directory:home,owner:'local-owner',tenant:'local',port:0,
    agent:{label:'Codex',workspace:'local-codex',root:agent.root,executable:agent.executable,
      args:[pins.adapter.path],searchPath:agent.searchPath,codexLaunch:{adapter:pins.adapter,native:pins.native}},
  });
}

/** A per-invocation transport choice for the simple installed registration.
 * Never rewrite an existing registration or override an advanced profile. */
export function withCodexHttps(value:unknown,home:string){
  if(!refreshable(value,home)||!value.agent.codexLaunch?.native)
    throw new SetupError('--codex-https 只适用于默认的本机 Codex 登记，未改动已有配置。');
  return {...value,agent:{...value.agent,label:'Codex (OpenAI HTTPS)',
    codexLaunch:{...value.agent.codexLaunch,transport:'openai-https' as const}}};
}

export async function setupLocal(profile:Awaited<ReturnType<typeof localProfile>>,flags:EntryFlags){
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw new SetupError('首次设置需要交互终端。请在本机运行 rundo。');
  const {home,file,registered}=profile;
  if(registered&&!flags.refresh)throw new SetupError('已有登记，未覆盖。运行 rundo 启动，或用 rundo doctor 检查。');
  if(flags.refresh&&!registered)throw new SetupError('尚无可更新的登记。运行 rundo 完成首次设置。');
  const previous=registered?await readConfig(file):undefined;
  if(registered&&!refreshable(previous,home))throw new SetupError('当前配置不是默认的本机登记，未修改。请在原管理入口核对。');
  const files=await installedLaunch(flags.native);
  const requested=flags.workspace??(previous as Registration|undefined)?.agent.root;
  const target=join(dirname(home),'Rundo-');
  if(requested&&(!pathOk(requested)||await realpath(requested).catch(()=>undefined)!==requested||
    !(await lstat(requested)).isDirectory()||requested===home||requested.startsWith(home+'/')||home.startsWith(requested+'/')))
    throw new SetupError('工作区需为已存在的独立目录，请用 pwd -P 确认绝对路径。');
  const original=requested?await lstat(requested,{bigint:true}):undefined;
  console.log('Rundo · '+(registered?'更新本机程序':'首次设置')+'\n  Codex   '+files.native!.path+
    '\n  工作区  '+(requested??target+'…（新建空目录）')+'\n  数据    '+home);
  console.log('使用本机 Codex 自己的登录。审批后才发送任务。工作区是起始目录，实际文件权限取决于 Codex。');
  if(registered)console.log('保留原工作区与账本。旧程序的待批任务不会自动转给新程序。');
  if(!await confirm(registered?'确认更新这份程序登记？':'使用以上设置？')){console.log('已取消，未更改登记。');return false;}
  const workspace=requested??await mkdtemp(target);
  try{
    const root=await lstat(workspace,{bigint:true});
    if(!root.isDirectory()||await realpath(workspace)!==workspace||
      original&&(original.ino!==root.ino||original.dev!==root.dev))
      throw new SetupError('确认期间工作区已变化，请重试。');
    const current=await installedLaunch(flags.native);
    if(!isDeepStrictEqual(files,current))throw new SetupError('确认期间程序已变化，请重试。');
    if(!registered)await initWebCodex(home,workspace,files.adapter.path,files);
    else{
      await readLocalToken(home);
      const next=await webCodexRegistration(home,workspace,files.adapter.path,files);
      const scratch=join(home,'.refresh-program');
      try{await mkdir(scratch,{mode:0o700});}
      catch{throw new SetupError('未取得更新锁。请检查是否有其他终端正在更新登记。');}
      try{
        const tmp=join(scratch,'server.json');
        await writeFile(tmp,JSON.stringify(next,null,2)+'\n',{flag:'wx',mode:0o600});
        if(!isDeepStrictEqual(previous,await readConfig(file)))throw new SetupError('登记已变更，请重新运行 rundo doctor。');
        await rename(tmp,file);
      }finally{await rm(scratch,{recursive:true,force:true});}
    }
    console.log('已登记工作区 '+workspace);
    return true;
  }catch(error){
    if(!requested)await rmdir(workspace).catch(()=>{});
    if(error instanceof SetupError||error instanceof LocalStartupFailure)throw error;
    throw new SetupError('未能写入本机配置。请运行 rundo doctor 检查目录、权限和已有登记。');
  }
}
