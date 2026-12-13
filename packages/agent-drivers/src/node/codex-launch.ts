import {codexPermissionBridge} from '@rundo/core';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {type BigIntStats,accessSync,closeSync,constants,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute} from 'node:path';

import type {PinnedCodexFile,CodexLaunch} from '@rundo/protocol/local-codex';
export type {PinnedCodexFile,CodexLaunch} from '@rundo/protocol/local-codex';

export class CodexPathError extends Error{}
const invalid=(reason:string)=>new CodexPathError(reason);

// Standard macOS installations put the signed CLI under root:admin /Applications.
// This exception never applies to a JS bridge, Homebrew prefix, or arbitrary .app.
export const desktopCodexPaths=[
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
  '/Applications/Codex.app/Contents/Resources/codex',
] as const;
const requirement='-R=identifier "codex" and anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "2DC432GLL2"';
let checkedDesktop:PinnedCodexFile|undefined;
function verifyDesktop(path:string,revision:string){
  // Signature verification is expensive. Never reuse it for another file identity.
  if(checkedDesktop?.path===path&&checkedDesktop.revision===revision)return;
  try{
    execFileSync('/usr/bin/codesign',['--verify','--strict',requirement,path],{
      env:{PATH:'/usr/bin:/bin'},stdio:'ignore',timeout:10_000,shell:false,
    });
  }catch{throw invalid('无法验证官方 Codex 桌面程序的 macOS 签名或发布者');}
  if(realpathSync(path)!==path||revisionOf(lstatSync(path,{bigint:true}))!==revision)throw invalid('检查期间程序已变化，请重试');
  checkedDesktop=Object.freeze({path,revision});
}
function revisionOf(s:BigIntStats){
  return createHash('sha256').update([s.dev,s.ino,s.mode,s.size,s.ctimeNs,s.mtimeNs].join(':')).digest('hex');
}

/** A local registration authorizes these exact local files, not an arbitrary environment overlay. */
export function pinCodexFile(candidate:string,role:'adapter'|'native'):PinnedCodexFile{
  if(!isAbsolute(candidate)||candidate.length>1024||/[\x00-\x1f\x7f]/.test(candidate))throw invalid('请输入绝对路径');
  try{
    let path:string;
    try{path=realpathSync(candidate);}catch(error){
      if(error instanceof Error&&'code' in error&&error.code==='ENOENT')throw invalid('文件不存在，或符号链接的目标不存在');
      throw invalid('无法解析文件的真实路径');
    }
    if(path.length>1024||/[\x00-\x1f\x7f]/.test(path))throw invalid('解析后的路径格式无效');
    if(role==='adapter'&&!/\.(?:[mc]?js)$/.test(path))throw invalid('适配器入口必须是 JavaScript 文件');
    const uid=process.getuid?.();if(uid===undefined)throw invalid('当前平台无法验证该文件的所有者');
    const desktop=role==='native'&&process.platform==='darwin'&&desktopCodexPaths.some(f=>f===path);
    for(let dir=dirname(path);;dir=dirname(dir)){
      const parent=lstatSync(dir);
      if(!parent.isDirectory())throw invalid('真实路径的上级不是目录');
      if(parent.uid!==uid&&parent.uid!==0)throw invalid('真实路径上的上级目录不属于当前用户或 root');
      if(desktop&&dir==='/Applications'&&parent.uid===0&&parent.gid===80&&(parent.mode&0o7777)===0o775)continue;
      if((parent.mode&0o022)!==0&&!(parent.uid===0&&(parent.mode&0o1000)!==0))throw invalid('真实路径上的上级目录允许组内或其他用户写入');
      if(dir===dirname(dir))break;
    }
    const s=lstatSync(path,{bigint:true});
    if(!s.isFile())throw invalid('解析后的目标不是普通文件');
    if(s.uid!==BigInt(uid)&&s.uid!==0n)throw invalid('文件不属于当前用户或 root');
    if((s.mode&0o022n)!==0n)throw invalid('文件允许组内或其他用户写入');
    try{accessSync(path,role==='adapter'?constants.R_OK:constants.X_OK);}catch{
      throw invalid(role==='adapter'?'当前用户无法读取文件':'当前用户无权执行该文件');
    }
    const revision=revisionOf(s);
    if(desktop)verifyDesktop(path,revision);
    return Object.freeze({path,revision});
  }catch(error){
    if(error instanceof CodexPathError)throw error;
    throw invalid('无法读取文件或上级目录的权限');
  }
}

/** --adapter may be any enrolled ACP program. A launch pin alone does not
 * prove that the program implements the Codex-specific permission modes. */
export function isCodexPermissionBridge(adapter:PinnedCodexFile|undefined){
  if(!adapter)return false;
  const {bytes,sha256}=codexPermissionBridge;
  try{
    const fd=openSync(adapter.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const stat=fstatSync(fd,{bigint:true});
      if(!stat.isFile()||stat.size!==BigInt(bytes)||revisionOf(stat)!==adapter.revision)return false;
      const data=Buffer.alloc(bytes);
      let at=0;
      while(at<bytes){
        const n=readSync(fd,data,at,bytes-at,at);
        if(!n)return false;
        at+=n;
      }
      return createHash('sha256').update(data).digest('hex')===sha256&&
        revisionOf(fstatSync(fd,{bigint:true}))===adapter.revision;
    }finally{closeSync(fd);}
  }catch{return false;}
}

export function codexLaunchCurrent(files:CodexLaunch,args:readonly string[]){
  try{
    const same=(before:PinnedCodexFile,role:'adapter'|'native')=>{
      if(role==='native'&&checkedDesktop?.path===before.path&&revisionOf(lstatSync(before.path,{bigint:true}))!==before.revision)return false;
      const now=pinCodexFile(before.path,role);
      return now.path===before.path&&now.revision===before.revision;
    };
    return args.length===1&&args[0]===files.adapter.path&&same(files.adapter,'adapter')&&(!files.native||same(files.native,'native'));
  }catch{return false;}
}
