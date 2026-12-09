import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {inspectEnrolledAcpReadiness,inspectLocalAcpV2} from '../../packages/agent-drivers/src/node/acp-stdio.ts';

it('uses the official v2 SDK over synthetic local stdio and refuses version downgrade',async()=>{
  const cwd=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-sdk-')));
  const executable=await realpath(process.execPath);
  const peer=fileURLToPath(new URL('../helpers/acp-v2-sdk-peer.mjs',import.meta.url));
  try{
    expect(await inspectLocalAcpV2({executable,cwd,args:[peer,'ready']})).toEqual({protocolVersion:2,authenticationChecked:false});
    await expect(inspectLocalAcpV2({executable,cwd,args:[peer,'permission']},AbortSignal.timeout(150))).rejects.toThrow();
    const legacy={executable,cwd,args:[peer,'legacy']};
    await expect(inspectLocalAcpV2(legacy)).rejects.toThrow();
    await expect(inspectEnrolledAcpReadiness(legacy,new AbortController().signal,()=>true))
      .resolves.toEqual({handshake:'version_mismatch',authentication:'unknown'});
    await expect(inspectLocalAcpV2({executable,cwd,args:[peer,'stall']},AbortSignal.timeout(80))).rejects.toThrow();
  }finally{
    await rm(cwd,{recursive:true,force:true});
  }
});
