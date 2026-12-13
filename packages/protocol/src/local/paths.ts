import {lstat} from 'node:fs/promises';
import {dirname,isAbsolute} from 'node:path';

/** Check a directory and every ancestor. A root-owned sticky directory is
 * permitted for private temporary workspaces. No symlinks are followed. */
export async function trustedLocalDirectory(path:string,uid=process.getuid?.()){
  if(uid===undefined||!isAbsolute(path))return false;
  for(let dir=path;;dir=dirname(dir)){
    const stat=await lstat(dir);
    if(!stat.isDirectory()||stat.uid!==0&&stat.uid!==uid||
      ((stat.mode&0o022)!==0&&!(stat.uid===0&&(stat.mode&0o1000)!==0)))return false;
    if(dirname(dir)===dir)return true;
  }
}
