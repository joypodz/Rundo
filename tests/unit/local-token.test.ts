import {chmod,lstat,mkdtemp,realpath,rename,rm,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {initLocalToken,readLocalToken} from '../../packages/protocol/src/local-token.ts';

it.skipIf(process.platform==='win32')('uses an atomic private token and refuses a directory or leaf symlink',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-local-token-')));
  const dir=join(root,'state'),credential=join(dir,'local.token');
  try{
    const [a,b]=await Promise.all([initLocalToken(dir),initLocalToken(dir)]);
    expect([a.created,b.created].sort()).toEqual([false,true]);
    const token=await readLocalToken(dir);
    expect(token).toMatch(/^[a-f0-9]{64}$/);
    expect((await lstat(credential)).mode&0o777).toBe(0o600);
    const alias=join(root,'alias');
    await symlink(dir,alias,'dir');
    await expect(readLocalToken(alias)).rejects.toThrow();
    const saved=join(dir,'saved');
    await rename(credential,saved);
    await symlink(saved,credential);
    await expect(readLocalToken(dir)).rejects.toThrow();
    await rm(credential);
    await rename(saved,credential);
    await chmod(credential,0o644);
    await expect(readLocalToken(dir)).rejects.toThrow();
  }finally{await rm(root,{recursive:true,force:true});}
});
