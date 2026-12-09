import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {AcpLocalAgentDriver} from '../../packages/agent-drivers/src/node/index.ts';

it.skipIf(!['linux','darwin'].includes(process.platform)).each([
  ['retirement-clear',true],['retirement-live-group',false],['retirement-open-tool',false],['busy-terminal',false],['cancel',true],
] as const)('only emits retirement after an attributed final frame and real local process drain (%s)',async(mode,expected)=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-exit-')));
  const executable=await realpath(process.execPath),peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const grant={owner:'owner',workspace:'fixture',root},owner={tenant:'fixture',actor:'owner'};
  const request={runId:'fixture-task',idempotencyKey:'fixture-task:start',prompt:'synthetic approved text'};
  const retirementReceipt=vi.fn(),finalReceipt=vi.fn(),text=vi.fn();
  const driver=new AcpLocalAgentDriver({
    resolve:async()=>({agent:{executable,cwd:root,args:[peer,mode],searchPath:[root]},grant,authorize:()=>true}),
    text,finalReceipt,retirementReceipt,
    async reconcileResult(_request,outcome){
      if(mode==='busy-terminal')return undefined;
      return outcome.stopReason==='cancelled'?{state:'cancelled'}:{state:'succeeded',summary:'terminal'};
    },
  });
  try{
    const {externalId}=await driver.start(request,owner);
    if(mode==='cancel'){
      await vi.waitFor(()=>expect(text).toHaveBeenCalled());
      await driver.requestCancel(externalId,request.runId+':cancel');
    }
    if(mode==='busy-terminal'){
      await vi.waitFor(async()=>await expect(driver.getStatus(externalId)).rejects.toThrow());
      expect(retirementReceipt).not.toHaveBeenCalled();
      return;
    }
    await vi.waitFor(async()=>expect(await driver.getStatus(externalId)).toMatchObject({
      state:mode==='cancel'?'cancelled':'succeeded',
    }));
    expect(finalReceipt).toHaveBeenCalledTimes(1);
    if(expected){
      expect(retirementReceipt).toHaveBeenCalledExactlyOnceWith({
        sessionId:'fixture-session',runId:request.runId,externalId,owner:owner.actor,workspace:grant.workspace,
        receiptId:expect.stringMatching(/^[a-f0-9-]{36}$/),processGroupGone:true,backgroundClear:true,
      },owner);
      expect(finalReceipt.mock.invocationCallOrder[0]!).toBeLessThan(retirementReceipt.mock.invocationCallOrder[0]!);
    }else expect(retirementReceipt).not.toHaveBeenCalled();
  }finally{await driver.close();await rm(root,{recursive:true,force:true});}
});
