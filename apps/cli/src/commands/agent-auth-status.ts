import {execFile} from 'node:child_process';
import {access,lstat,realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter,dirname,isAbsolute,join} from 'node:path';

export type NativeAuthStatus='signed-in'|'signed-out'|'not-found'|'not-supported'|'unknown';
type Probe=Readonly<{code:number;output:string}>;
const vendors={
  codex:{file:'codex',args:['login','status']},
  'claude-code':{file:'claude',args:['auth','status']},
} as const;
type Vendor=keyof typeof vendors;
const vendor=(name:string):name is Vendor=>Object.hasOwn(vendors,name);

export function readNativeAuthStatus(name:Vendor,reply:Probe):NativeAuthStatus{
  if(reply.code!==0&&reply.code!==1)return 'unknown';
  if(name==='codex'){
    if(reply.code===0&&/^Logged in using [^\r\n]+\r?$/m.test(reply.output))return 'signed-in';
    if(reply.code===1&&/^Not logged in\r?$/m.test(reply.output))return 'signed-out';
    return 'unknown';
  }
  try{
    const data=JSON.parse(reply.output);
    if(!data||Array.isArray(data)||typeof data.loggedIn!=='boolean')return 'unknown';
    return data.loggedIn&&reply.code===0?'signed-in':!data.loggedIn&&reply.code===1?'signed-out':'unknown';
  }catch{return 'unknown';}
}

async function trustedDirectory(path:string,uid:number){
  try{
    if(!isAbsolute(path)||await realpath(path)!==path)return false;
    for(let part=path;;part=dirname(part)){
      const info=await lstat(part);
      if(!info.isDirectory()||(info.uid!==0&&info.uid!==uid)||(info.mode&0o022)!==0)return false;
      if(part===dirname(part))return true;
    }
  }catch{return false;}
}
async function trustedTool(name:string,directories:readonly string[],uid:number){
  for(const dir of directories){
    try{
      const file=await realpath(join(dir,name)),info=await lstat(file,{bigint:true});
      if(!await trustedDirectory(dirname(file),uid)||!info.isFile()||(info.uid!==0n&&info.uid!==BigInt(uid))||(info.mode&0o022n)!==0n)continue;
      await access(file,constants.X_OK);
      return file;
    }catch{/* Do not report discovered paths. */}
  }
}

function launch(path:string,args:readonly string[],home:string,dirs:readonly string[]){
  return new Promise<Probe|undefined>(resolve=>{
    // Use documented noninteractive subcommands; no project settings, shell, app credentials,
    // debugger environment or child output is forwarded by Rundo.
    const child=execFile(path,[...args],{cwd:home,env:{HOME:home,PATH:dirs.join(delimiter),LANG:'C',LC_ALL:'C',
      NO_COLOR:'1',CI:'1',DISABLE_TELEMETRY:'1',DISABLE_AUTOUPDATER:'1'},timeout:1800,killSignal:'SIGKILL',maxBuffer:8192,
      windowsHide:true,shell:false,encoding:'utf8'},(error,output,diagnostic)=>{
      clearTimeout(deadline);
      if(error&&typeof error.code!=='number'){resolve(undefined);return;}
      resolve({code:(error?.code as number|undefined)??0,output:args[0]==='login'?output+'\n'+diagnostic:output});
    });
    const deadline=setTimeout(()=>{
      child.kill('SIGKILL');child.stdout?.destroy();child.stderr?.destroy();
      resolve(undefined);
    },2200);
    child.stdin?.end();
  });
}

export async function nativeAuthStatus(name:string,env:NodeJS.ProcessEnv=process.env):Promise<NativeAuthStatus>{
  if(!vendor(name)||process.platform==='win32'||process.getuid===undefined)return 'not-supported';
  const uid=process.getuid();
  try{
    const home=await realpath(homedir());
    if(!await trustedDirectory(home,uid))return 'unknown';
    const paths=[...new Set((env.PATH??'').split(delimiter).filter(isAbsolute))].slice(0,32);
    const directories=(await Promise.all(paths.map(async path=>{
      try{
        const physical=await realpath(path);
        // Require the discovered parent chain itself to be trusted before following a binary alias.
        if(path!==physical)return undefined;
        return await trustedDirectory(physical,uid)?physical:undefined;
      }catch{return undefined;}
    }))).filter((path):path is string=>Boolean(path));
    const {file,args}=vendors[name],executable=await trustedTool(file,directories,uid);
    if(!executable)return 'not-found';
    const reply=await launch(executable,args,home,directories);
    return reply?readNativeAuthStatus(name,reply):'unknown';
  }catch{return 'unknown';}
}

export const nativeAuthLabel:Record<NativeAuthStatus,string>={
  'signed-in':'原生 CLI 报告已登录','signed-out':'原生 CLI 报告未登录',
  'not-found':'未找到可安全检查的原生 CLI','not-supported':'不支持无交互检查','unknown':'原生 CLI 登录态未确认',
};
