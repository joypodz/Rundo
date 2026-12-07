import {isAbsolute,relative,sep} from 'node:path';

export {protectedWorkspaceSegment as sealedWorkspaceSegment} from '@rundo/protocol';

export function withinWorkspace(root:string,path:string){
  const rel=relative(root,path);
  return rel===''||(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep));
}

/** Scope restrictions for canonical Unix paths; no path is opened by this check. */
export function systemWorkspacePath(path:string){
  if(sep!=='/')return false;
  const canonical=path.toLowerCase();
  return ['/etc','/private/etc','/proc','/sys','/dev','/run','/usr','/bin','/sbin','/system','/private/var/db','/var/db']
    .some(root=>withinWorkspace(root,canonical));
}
