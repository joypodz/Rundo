import {createHash} from 'node:crypto';
import {accessSync,constants,lstatSync,realpathSync} from 'node:fs';
import {dirname,isAbsolute} from 'node:path';

export type PinnedCodexFile=Readonly<{path:string;revision:string}>;
export type CodexLaunch=Readonly<{adapter:PinnedCodexFile;native?:PinnedCodexFile}>;

/** A dev registration authorizes these exact local files, not an arbitrary environment overlay. */
export function pinCodexFile(candidate:string,role:'adapter'|'native'):PinnedCodexFile{
  const bad=()=>Error('Codex 路径必须指向可信且已安装的文件；请检查绝对路径、所有者和权限。');
  if(!isAbsolute(candidate)||candidate.length>1024||/[\x00-\x1f\x7f]/.test(candidate))throw bad();
  try{
    const path=realpathSync(candidate);
    if(path.length>1024||/[\x00-\x1f\x7f]/.test(path)||role==='adapter'&&!/\.(?:[mc]?js)$/.test(path))throw bad();
    const uid=process.getuid?.();if(uid===undefined)throw bad();
    for(let dir=dirname(path);;dir=dirname(dir)){
      const s=lstatSync(dir);
      if(!s.isDirectory()||(s.uid!==uid&&s.uid!==0)||((s.mode&0o022)!==0&&!(s.uid===0&&(s.mode&0o1000)!==0)))throw bad();
      if(dir===dirname(dir))break;
    }
    const s=lstatSync(path,{bigint:true});
    if(!s.isFile()||(s.uid!==BigInt(uid)&&s.uid!==0n)||(s.mode&0o022n)!==0n)throw bad();
    accessSync(path,role==='adapter'?constants.R_OK:constants.X_OK);
    const revision=createHash('sha256').update([s.dev,s.ino,s.mode,s.size,s.ctimeNs,s.mtimeNs].join(':')).digest('hex');
    return Object.freeze({path,revision});
  }catch{throw bad();}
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
