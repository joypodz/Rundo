import {createHash} from 'node:crypto';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {runApprovedAcpTurn} from '../../packages/agent-drivers/src/node/acp-session.ts';

it('uses a scoped SDK session, preserves prompt attribution and streams only same-session output',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-session-')));
  const executable=await realpath(process.execPath),peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const grant={owner:'owner',workspace:'fixture',root};
  const intent={taskId:'fixture-task',key:'fixture-turn',prompt:'synthetic approved text'};
  const digest=createHash('sha256').update(intent.prompt).digest('hex');
  const output=vi.fn();
  const authorize=vi.fn(x=>x.owner===grant.owner&&x.workspace===grant.workspace&&x.key===intent.key&&x.digest===digest);
  const command={executable,cwd:root,args:[peer,'ready']};
  try{
    await expect(runApprovedAcpTurn(command,grant,intent,()=>false,output)).rejects.toThrow();
    expect(output).not.toHaveBeenCalled();
    await expect(runApprovedAcpTurn(command,grant,intent,authorize,output)).resolves.toEqual({
      foregroundEnded:true,stopReason:'end_turn',
    });
    expect(output).toHaveBeenCalledExactlyOnceWith({text:'fixture output',messageId:'fixture-agent'});
    output.mockClear();
    await expect(runApprovedAcpTurn({...command,args:[peer,'unowned']},grant,intent,authorize,output,AbortSignal.timeout(400))).rejects.toThrow();
    expect(output).not.toHaveBeenCalled();
  }finally{
    await rm(root,{recursive:true,force:true});
  }
});
