import {mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {runApprovedAcpTurn} from '../../packages/agent-drivers/src/node/acp-session.ts';

it('routes an SDK stdio read request through the explicit physical workspace review',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-permission-')));
  try{
    await writeFile(join(root,'approval.txt'),'synthetic');
    const executable=await realpath(process.execPath);
    const fixture=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
    const review=vi.fn(async()=>true);
    const result=await runApprovedAcpTurn({executable,cwd:root,args:[fixture,'permission']},
      {owner:'fixture-owner',workspace:'fixture-workspace',root},
      {taskId:'fixture-task',key:'fixture-task:start',prompt:'synthetic approved text'},()=>true,()=>{},
      undefined,undefined,undefined,review);
    expect(result).toMatchObject({foregroundEnded:true,stopReason:'end_turn'});
    expect(review).toHaveBeenCalledExactlyOnceWith({
      owner:'fixture-owner',workspace:'fixture-workspace',taskId:'fixture-task',sessionId:'fixture-session',
      toolCallId:'fixture-read',path:join(root,'approval.txt'),
    },expect.any(AbortSignal));
  }finally{await rm(root,{recursive:true,force:true});}
});
