import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {runApprovedAcpTurn} from '../../packages/agent-drivers/src/node/acp-session.ts';

it.each(['steer','queue'] as const)('delivers one approved live %s in the original ACP session',async mode=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-live-followup-')));
  try{
    const executable=await realpath(process.execPath),peer=fileURLToPath(new URL('../helpers/acp-v2-live-followup-peer.mjs',import.meta.url));
    const output=vi.fn(),settle=vi.fn();
    const claim=vi.fn().mockReturnValueOnce({id:'follow-up-id',mode,text:'approved supplement'}).mockReturnValue(undefined);
    const result=await runApprovedAcpTurn({executable,cwd:root,args:[peer,mode]},
      {owner:'fixture-owner',workspace:'fixture-workspace',root},{taskId:'fixture',key:'fixture:start',prompt:'first'},
      ()=>true,output,undefined,undefined,undefined,undefined,undefined,{claim,settle});
    expect(result.stopReason).toBe('end_turn');
    expect(output.mock.calls.map(([event])=>event.text)).toEqual(['first','second']);
    expect(settle).toHaveBeenCalledExactlyOnceWith('follow-up-id','next');
  }finally{await rm(root,{recursive:true,force:true});}
});
