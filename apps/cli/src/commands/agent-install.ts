import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {constants} from 'node:fs';
import {access,lstat,realpath} from 'node:fs/promises';
import {delimiter,isAbsolute,join} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {builtInPlan} from './agent-plan.ts';

type Manager='npm'|'pnpm'|'brew';
type Executable=Readonly<{path:string;platform:NodeJS.Platform;fingerprint:string}>;
type InstallSelection=Readonly<{agent:string;manager:Manager;executable:string;args:readonly string[]}>;
type InstallPort=Readonly<{
  locate(manager:Manager):Promise<Executable|undefined>;
  confirm(selection:InstallSelection):Promise<boolean>;
  run(executable:Executable,args:readonly string[]):Promise<void>;
}>;

function isManager(value:string):value is Manager{return value==='npm'||value==='pnpm'||value==='brew';}

/** A fixed package-manager selection from the built-in catalog, never from an uploaded manifest. */
export async function installBuiltIn(name:string,manager:string,port:InstallPort,
  env:NodeJS.ProcessEnv=process.env,platform=process.platform,
){
  if(!isManager(manager))throw Error('请选择 npm、pnpm 或 brew');
  const plan=await builtInPlan(name,env,platform);
  const choice=plan.options.find(option=>option.packageManager===manager);
  if(!choice)throw Error('这个 Agent 没有对应的安装配方');
  if(plan.available)return {status:'already-available' as const,name:plan.name,authStatus:'not-checked' as const};
  const executable=await port.locate(manager);
  if(!executable||!isAbsolute(executable.path)||executable.platform!==platform)throw Error('未找到可直接运行的包管理器');
  const args=Object.freeze([...choice.argv]);
  const selected=Object.freeze({agent:plan.name,manager,executable:executable.path,args});
  if(await port.confirm(selected)!==true)return {status:'declined' as const,name:plan.name};
  // The executable may change while the confirmation is open; recheck before running it.
  const current=await port.locate(manager);
  if(!current||current.path!==executable.path||current.fingerprint!==executable.fingerprint||
    current.platform!==executable.platform)throw Error('确认后包管理器发生变化，未安装');
  await port.run(current,args);
  const observed=await builtInPlan(name,env,platform);
  return {status:'installer-finished' as const,name:plan.name,available:observed.available,
    authStatus:'not-checked' as const};
}

async function locateTrustedTool(name:Manager,env:NodeJS.ProcessEnv,platform:NodeJS.Platform){
  // A Windows .cmd shim needs a shell; never enable one to get around it.
  const suffix=platform==='win32'?'.exe':'';
  const paths=[...new Set((env.PATH??'').split(platform==='win32'?';':delimiter).filter(isAbsolute))].slice(0,64);
  for(const directory of paths){
    try{
      const path=await realpath(join(directory,name+suffix));
      if(/[\x00-\x1f\x7f]/.test(path))continue;
      const info=await lstat(path,{bigint:true});
      if(!info.isFile()||(platform!=='win32'&&(info.mode&0o022n)!==0n))continue;
      await access(path,constants.X_OK);
      return {path,platform,fingerprint:[info.dev,info.ino,info.size,info.mtimeNs,info.ctimeNs].join(':')};
    }catch{/* Do not echo PATH or failed candidates. */}
  }
}

export async function interactiveInstall(name:string,manager:string,env:NodeJS.ProcessEnv=process.env){
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('安装需要交互终端确认；仅查看请使用 agent plan');
  const tty=createInterface({input:process.stdin,output:process.stdout});
  try{
    return await installBuiltIn(name,manager,{
      locate:tool=>locateTrustedTool(tool,env,process.platform),
      async confirm(selection){
        const shown=[selection.executable,...selection.args].map(value=>JSON.stringify(value)).join(' ');
        const answer=await tty.question('将运行：'+shown+'\n这会修改本机全局工具，不登录。输入 INSTALL 继续：');
        return answer==='INSTALL';
      },
      async run(executable,args){
        const child=spawn(executable.path,[...args],{env,shell:false,stdio:'inherit',windowsHide:true});
        const [code]=await once(child,'close');
        if(code!==0)throw Error('包管理器未成功完成安装');
      },
    },env);
  }finally{tty.close();}
}
