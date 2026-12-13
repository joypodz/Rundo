// The doctor and supervisor share these rules. None of these probes starts an Agent,
// reads its credentials, opens a listener, downloads a package or submits a prompt.
import {locateNativeCodex} from '../apps/server/src/terminal/native-codex.ts';
import {access, lstat, realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter,dirname,isAbsolute,join} from 'node:path';
import {CodexPathError,pinCodexFile,type CodexLaunch} from '../packages/agent-drivers/src/node/codex-launch.ts';
import {resolveDevCodexAdapter,WorkspaceAdapterError} from './dev-codex-adapter.ts';
import {trustedLocalDirectory} from '../packages/protocol/src/local/paths.ts';
import {LocalModelChat} from '../apps/server/src/gateway/model-chat.ts';

export type DevKind='registered'|'codex'|'custom'|'fake'|'qoder';
const kinds:DevKind[]=['registered','codex','custom','fake','qoder'];
const scenarios=['stream','approval','artifact','failure','timeout'];
export const devHelp=[
  'pnpm dev             临时预览，自动打开浏览器，不用账号或已有登记',
  'pnpm dev:codex       使用已安装的本机 Codex 和它自己的登录',
  'pnpm dev:codex --codex-https   使用 OpenAI HTTPS 流，适用于 WebSocket 反复重连',
  'pnpm dev:setup       第一次使用时，先按冻结锁文件安装依赖再预览',
  'pnpm dev --inspect   为预览服务开启本机 Node 调试端口',
  'pnpm dev [--no-open] [--select | --auto | --driver=codex|qoder|custom|registered|fake]',
  '         [--adapter <绝对路径>] [--codex-path <绝对路径>] [--chat-model=本机名称:标签]',
  '         [--scenario=stream|approval|artifact|failure|timeout] [--doctor]',
  '其他命令可用 --guide、--login、--login-status、--help。',
].join('\n');
export class DevUsage extends Error{}
const invalid=()=>new DevUsage('开发参数无效或有冲突。用法：'+devHelp);
const validPath=(s:string)=>s.length<=1024&&isAbsolute(s)&&!/[\x00-\x1f\x7f]/.test(s);

export function parseDevArgs(args:string[],env:NodeJS.ProcessEnv=process.env){
  const fields:Record<string,string|undefined>={};
  const switches=new Set<string>();
  for(let i=0;i<args.length;i++){
    const arg=args[i]!;
    if(['--select','--doctor','--local-codex','--codex-https','--no-open','--auto','--inspect'].includes(arg)){
      if(switches.has(arg))throw invalid();
      switches.add(arg);continue;
    }
    const m=/^--(driver|adapter|codex-path|scenario|chat-model)(?:=(.*))?$/.exec(arg);
    if(!m||fields[m[1]!]!==undefined)throw invalid();
    const val=m[2]??args[++i];if(!val||val.startsWith('--'))throw invalid();fields[m[1]!]=val;
  }
  const select=switches.has('--select'),doctor=switches.has('--doctor'),auto=switches.has('--auto');
  const local=switches.has('--local-codex'),inspect=switches.has('--inspect'),noOpen=switches.has('--no-open');
  if(local){
    if(fields.driver||select||auto)throw invalid();
    fields.driver='codex';
  }
  if(auto&&(select||fields.driver||fields.adapter||fields['codex-path']||fields.scenario))throw invalid();
  if(inspect&&(select||auto||doctor))throw invalid();
  // Explicit mode changes must not carry a path/scenario from a different env-selected driver.
  const same=!select&&(!fields.driver||!env.RUNDO_DEV_DRIVER||env.RUNDO_DEV_DRIVER===fields.driver);
  const kind=fields.driver??(select?undefined:env.RUNDO_DEV_DRIVER);
  if(kind!==undefined&&!kinds.includes(kind as DevKind))throw invalid();
  const entry=fields.adapter??(same&&kind!=='fake'&&kind!=='registered'?env.RUNDO_DEV_ADAPTER:undefined);
  const codexHttps=switches.has('--codex-https');
  if(codexHttps&&(!local||entry!==undefined))throw invalid();
  const native=fields['codex-path']??(same&&(kind===undefined||kind==='codex')?env.RUNDO_DEV_CODEX_PATH:undefined);
  const scenario=fields.scenario;const rawChat=fields['chat-model'];
  if(!fields.driver&&!select&&((env.RUNDO_DEV_ADAPTER!==undefined&&(kind==='fake'||kind==='registered'))||
    (env.RUNDO_DEV_CODEX_PATH!==undefined&&kind!==undefined&&kind!=='codex')))throw invalid();
  const selectedKind=kind??(entry!==undefined||native!==undefined?'codex':scenario!==undefined?'fake':undefined);
  if((entry!==undefined&&!validPath(entry))||(native!==undefined&&!validPath(native))||
     (select&&(doctor||selectedKind||scenario))||(entry!==undefined&&['registered','fake'].includes(selectedKind!))||
     (native!==undefined&&selectedKind!=='codex')||(scenario!==undefined&&(selectedKind!=='fake'||!scenarios.includes(scenario))))throw invalid();
  const chat=rawChat===undefined?undefined:LocalModelChat.safeParse({provider:'ollama',model:rawChat});
  if(chat&&!chat.success)throw new DevUsage('模型聊天需要已安装的本机模型及显式标签，例如 gemma3:4b；不接受 cloud 型号。');
  if(chat&&selectedKind==='fake')throw new DevUsage('Fake 模式不调用模型。请去掉 --chat-model 或选择非 Fake 运行端。');
  if(inspect&&(chat||selectedKind&&selectedKind!=='fake'))throw new DevUsage('调试端口只用于不带真实 Agent 的临时预览。');
  return {select,doctor,auto,inspect,noOpen,local,codexHttps,kind:selectedKind as DevKind|undefined,entry,native,scenario,modelChat:chat?.data};
}

/** A plain development run never probes a user's private registration. */
export async function launchKind(flags:ReturnType<typeof parseDevArgs>,env=process.env,home=homedir()):Promise<DevKind>{
  if(flags.auto)return defaultDevKind(flags.kind,env,home);
  return flags.kind??(flags.modelChat?'codex':'fake');
}
export async function devNativePath(value?:string){
  if(value)return value;
  try{return await locateNativeCodex();}
  catch(error){throw new DevUsage(error instanceof Error?error.message:'无法定位本机 Codex。');}
}

export async function defaultDevKind(kind:DevKind|undefined,env=process.env,home=homedir()):Promise<DevKind>{
  if(kind)return kind;
  const configured=env.RUNDO_HOME??env.RUNDO_DAEMON_DIR??join(home,'.rundo');
  // A broken/private deployment is never replaced with an unrelated temporary registration.
  if(!isAbsolute(configured)||(env.RUNDO_HOME!==undefined&&env.RUNDO_DAEMON_DIR!==undefined&&env.RUNDO_HOME!==env.RUNDO_DAEMON_DIR)||
    ['RUNDO_DB_URL','RUNDO_REDIS_URL','REDIS_URL','RUNDO_STATEBUS_NAMESPACE','RUNDO_PLUGINS_DIR'].some(key=>env[key]!==undefined))return 'registered';
  try{await lstat(join(configured,'server.json'));return 'registered';}
  catch(err){if(!(err instanceof Error&&'code' in err&&err.code==='ENOENT'))throw err;}
  return 'codex';
}
export async function physicalExecutable(candidate:string,allowCurrentNode=false){
  try{
    if(!validPath(candidate))throw invalid();
    const path=await realpath(candidate),s=await lstat(path);
    // Managed Node toolchains can belong to a separate read-only image owner. Only the
    // exact running Node executable, and only as an explicit custom selection, gets this exception.
    const self=allowCurrentNode&&path===await realpath(process.execPath);
    if(!validPath(path)||!s.isFile()||(s.mode&0o022)!==0||
      (!self&&((s.uid!==0&&s.uid!==process.getuid?.())||!await trustedLocalDirectory(dirname(path)))))throw invalid();
    await access(path,constants.X_OK);return path;
  }catch{throw new DevUsage('ACP 路径必须指向本机已安装且权限安全的可执行文件。');}
}
async function hasNativeCodex(path:string){
  for(const dir of path.split(delimiter).slice(0,64)){
    if(!validPath(dir))continue;
    try{await physicalExecutable(join(dir,'codex'));return true;}catch{/* Information only. */}
  }
  return false;
}
export async function probeDevCodex(entry?:string,native?:string,env=process.env,home=homedir()){
  const pin=(path:string,role:'adapter'|'native')=>{
    try{return pinCodexFile(path,role);}catch(error){
      const reason=error instanceof CodexPathError?error.message:'未能验证文件';
      throw new DevUsage(role==='native'?`指定的 Codex 未通过检查：${reason}。没有回退到内置 Codex。若只想验证网页流程，请移除 --codex-path 和 RUNDO_DEV_CODEX_PATH，再运行 pnpm dev --driver=codex。`:
        `指定的 Codex ACP 入口未通过检查：${reason}。--adapter 应指向可信的已安装适配器 JS 入口，不是 codex 命令；没有改选其他适配器。`);
    }
  };
  const nativePin=native===undefined?undefined:pin(native,'native');
  let selected;
  try{selected=entry===undefined?await resolveDevCodexAdapter(env.PATH??'',home):{entry,source:'explicit' as const};}
  catch(error){if(error instanceof WorkspaceAdapterError)throw new DevUsage(error.message);throw error;}
  const found=selected?.entry;
  if(!found)return {reason:(nativePin||await hasNativeCodex(env.PATH??'')?'检测到本机 codex，但它不是 Codex ACP 适配器。':'未检测到可用的 Codex ACP 适配器。')+
    ' 不需要 server.json。在项目根目录执行 pnpm install --frozen-lockfile，再运行 pnpm dev --driver=codex。若已有适配器，也可用 --adapter /绝对路径/入口.js。只测界面可显式运行 pnpm dev --driver=fake。'};
  const files:CodexLaunch={adapter:pin(found,'adapter'),...(nativePin?{native:nativePin}:{})};
  return {files,source:selected?.source,version:selected&&'version' in selected?selected.version:undefined};
}

export async function devDoctor(args:string[]){
  const flags=parseDevArgs(args);const kind=await launchKind(flags);
  if(kind==='registered'){const {diagnoseLocalWeb}=await import('../apps/server/src/runtime/local-command.ts');await diagnoseLocalWeb();return;}
  if(kind==='codex'){
    const r=await probeDevCodex(flags.entry,flags.local?await devNativePath(flags.native):flags.native);if(!r.files)throw new DevUsage(r.reason!);
    if(flags.codexHttps&&r.source!=='workspace')throw new DevUsage('--codex-https 需要项目锁定版本的 Codex ACP 适配器。');
    console.log('开发自检通过：已找到 Codex ACP 入口（'+(r.source==='workspace'?'项目锁定版本 '+r.version:r.source==='explicit'?'显式指定':'私有目录或 PATH')+'）。'+(r.files.native?'将通过 CODEX_PATH 将本机 Codex 指定给适配器。':'未指定本机 codex 命令；官方适配器默认使用其自带的 Codex。'));
    if(r.files.native)console.log('本机程序 '+r.files.native.path);
    if(flags.codexHttps)console.log('已选择 OpenAI HTTPS 流。自定义网关或代理地址请保留原连接方式。');
  }else if(kind==='fake')console.log('开发自检通过。'+(flags.kind?'显式选择 Fake':'默认临时预览')+'，不会调用真实 Agent。');
  else{
    if(!flags.entry)throw new DevUsage('请通过 --adapter 或 RUNDO_DEV_ADAPTER 指定已安装的 ACP 可执行文件。');
    await physicalExecutable(flags.entry,kind==='custom');console.log('开发自检通过：已找到 '+kind+' 可执行入口。');
  }
  console.log('临时模式不需要 server.json。未启动服务或 Agent，未握手、未检查登录、未发送任务。');
}

/** A bundled account command must use the same adapter as this dev selection, never a second PATH search. */
export async function devLogin(args:string[]){
  const commands=args.filter(arg=>arg==='--login'||arg==='--login-status');
  if(commands.length!==1)throw new DevUsage('登录和登录状态不能同时请求。');
  const rest=args.filter(arg=>arg!==commands[0]);
  const flags=parseDevArgs(rest);
  if(flags.select||flags.doctor||flags.modelChat||flags.auto||flags.inspect||flags.noOpen||flags.local||(flags.kind&&flags.kind!=='codex')||flags.native)
    throw new DevUsage('此命令只适用于 Codex ACP 自带的 Codex。显式选择本机 Codex 时，请通过该执行文件自己的 login 或 login status 完成操作。');
  const r=await probeDevCodex(flags.entry);if(!r.files)throw new DevUsage(r.reason!);
  const {loginBundledCodex}=await import('../apps/cli/src/commands/codex-login.ts');
  return loginBundledCodex(commands[0]==='--login-status',r.files.adapter.path);
}
