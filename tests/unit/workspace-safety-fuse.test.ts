import {link,mkdir,mkdtemp,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import {workspaceSafetyFuse} from '../../packages/agent-drivers/src/node/safety-fuse.ts';

it('scopes approval review by owner and canonical file, rejecting links, swaps and revoked authority',async()=>{
  const tmp=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-safety-')));
  try{
    const root=join(tmp,'allowed'),neighbor=join(tmp,'neighbor');
    await mkdir(root);await mkdir(neighbor);
    const path=join(root,'input.txt'),outside=join(neighbor,'input.txt');
    await writeFile(path,'fixture');await writeFile(outside,'fixture');
    const scope={owner:'local-owner',workspace:'a'};
    const active=vi.fn(()=>true);
    const fuse=await workspaceSafetyFuse({...scope,root},active);
    await expect(fuse.inspectRead({...scope,path})).resolves.toMatchObject({root,path});
    await expect(fuse.inspectRead({...scope,owner:'other',path})).rejects.toThrow();
    await expect(fuse.inspectRead({...scope,path:outside})).rejects.toThrow();
    if(process.platform!=='win32'){
      const entry=join(root,'linked.txt');
      await symlink(outside,entry);
      await expect(fuse.inspectRead({...scope,path:entry})).rejects.toThrow();
      const hard=join(root,'shared.txt');
      await link(outside,hard);
      await expect(fuse.inspectRead({...scope,path:hard})).rejects.toThrow();
    }
    active.mockReturnValueOnce(false);
    await expect(fuse.inspectRead({...scope,path})).rejects.toThrow();
    await rename(root,join(tmp,'moved'));await mkdir(root);await writeFile(path,'replacement');
    await expect(fuse.inspectRead({...scope,path})).rejects.toThrow();
  }finally{await rm(tmp,{recursive:true,force:true});}
});
