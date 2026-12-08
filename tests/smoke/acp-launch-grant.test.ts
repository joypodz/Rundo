import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {withLocalAcpV2} from '../../packages/agent-drivers/src/node/acp-stdio.ts';

it('rechecks authority before spawning and aborts an otherwise silent authorized child after revocation',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-spawn-grant-')));
  const executable=await realpath(process.execPath);
  const peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const agent={executable,cwd:root,args:[peer]};
  const forbidden=vi.fn(async()=>undefined);
  try{
    await expect(withLocalAcpV2(agent,5000,undefined,forbidden,undefined,()=>false)).rejects.toThrow();
    expect(forbidden).not.toHaveBeenCalled();
    let active=true;
    const entered=Promise.withResolvers<void>();
    const out=withLocalAcpV2(agent,5000,undefined,async(_context,_init,stop)=>{
      entered.resolve();
      if(!stop.aborted)await new Promise<void>(resolve=>stop.addEventListener('abort',()=>resolve(),{once:true}));
      return true;
    },undefined,()=>active);
    const handled=expect(out).rejects.toThrow('ACP 启动配置无效');
    await entered.promise;
    active=false;
    await handled;
  }finally{await rm(root,{recursive:true,force:true});}
},7000);
