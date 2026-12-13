import {constants} from 'node:fs';
import {access,lstat} from 'node:fs/promises';
import {delimiter,isAbsolute,join,normalize} from 'node:path';
import {desktopCodexPaths} from '@rundo/agent-drivers/node/codex-launch';

/**
 * Locate an installed CLI, never a dependency injected into PATH by a package runner.
 * Callers must pin this result before launch. A broken first match is an error, not
 * permission to silently switch accounts by choosing a different installation.
 */
export async function locateNativeCodex(path=process.env.PATH??'',platform=process.platform){
  const candidates=new Set<string>();
  for(const part of path.split(delimiter).slice(0,128)){
    if(!isAbsolute(part)||/[\x00-\x1f\x7f]/.test(part))continue;
    const dir=normalize(part);
    if(dir.split('/').includes('node_modules'))continue;
    candidates.add(join(dir,'codex'));
  }
  if(platform==='darwin')for(const file of desktopCodexPaths)candidates.add(file);
  for(const file of candidates){
    const info=await lstat(file).catch(e=>{
      if(e?.code!=='ENOENT'&&e?.code!=='ENOTDIR')throw Error('无法检查本机 Codex。请核对 PATH，或显式指定可执行文件。');
    });
    if(!info)continue;
    if(!info.isFile()&&!info.isSymbolicLink())continue;
    try{await access(file,constants.X_OK);}
    catch{throw Error('找到的本机 Codex 无法执行。请检查权限和符号链接，或显式指定可执行文件。');}
    return file;
  }
  throw Error('未找到本机 Codex。请先安装 Codex CLI 并用 codex login 登录，或显式指定其可执行文件。');
}
