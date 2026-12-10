import {createHash} from 'node:crypto';
import {accessSync,constants,lstatSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute} from 'node:path';

export type PinnedCodexFile=Readonly<{path:string;revision:string}>;
export type CodexLaunch=Readonly<{adapter:PinnedCodexFile;native?:PinnedCodexFile}>;

export class CodexPathError extends Error{}
const invalid=(reason:string)=>new CodexPathError(reason);

/** A dev registration authorizes these exact local files, not an arbitrary environment overlay. */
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
    for(let dir=dirname(path);;dir=dirname(dir)){
      const parent=lstatSync(dir);
      if(!parent.isDirectory())throw invalid('真实路径的上级不是目录');
      if(parent.uid!==uid&&parent.uid!==0)throw invalid('真实路径上的上级目录不属于当前用户或 root');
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
    const revision=createHash('sha256').update([s.dev,s.ino,s.mode,s.size,s.ctimeNs,s.mtimeNs].join(':')).digest('hex');
    return Object.freeze({path,revision});
  }catch(error){
    if(error instanceof CodexPathError)throw error;
    throw invalid('无法读取文件或上级目录的权限');
  }
}

export function codexLaunchCurrent(files:CodexLaunch,args:readonly string[]){
  try{
    const same=(before:PinnedCodexFile,role:'adapter'|'native')=>{
      const now=pinCodexFile(before.path,role);
      return now.path===before.path&&now.revision===before.revision;
    };
    return args.length===1&&args[0]===files.adapter.path&&same(files.adapter,'adapter')&&(!files.native||same(files.native,'native'));
  }catch{return false;}
}
