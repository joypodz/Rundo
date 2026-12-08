import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {AcpLocalAgentDriver} from '../../packages/agent-drivers/src/node/index.ts';

it('starts via approved real SDK, admits the original receipt once, and requires independent terminal evidence',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-worker-')));
  const executable=await realpath(process.execPath),peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const grant={owner:'owner',workspace:'fixture',root};
  const intent={runId:'fixture-task',idempotencyKey:'fixture-task:start',prompt:'synthetic approved text'};
  const hooks={
    resolve:vi.fn(async()=>({agent:{executable,cwd:root,args:[peer,'ready']},grant,authorize:()=>true})),
    text:vi.fn(),
    reconcileResult:vi.fn(async()=>undefined),
  };
  const driver=new AcpLocalAgentDriver(hooks);
  try{
    const [first,second]=await Promise.all([driver.start(intent),driver.start(intent)]);
    expect(first).toEqual(second);
    expect(hooks.resolve).toHaveBeenCalledTimes(1);
    await vi.waitFor(()=>expect(hooks.reconcileResult).toHaveBeenCalledTimes(1));
    expect(hooks.text).toHaveBeenCalledWith(expect.objectContaining({runId:intent.runId,externalId:first.externalId,text:'fixture output'}));
    await expect(driver.getStatus(first.externalId)).rejects.toThrow(/未确认/);
    await expect(driver.start(intent)).rejects.toThrow(/不自动重试/);
    expect(hooks.resolve).toHaveBeenCalledTimes(1);
    expect(driver.capabilities.cancellation).toBe(false);
  }finally{
    await driver.close();
    await rm(root,{recursive:true,force:true});
  }
});

it('closing the driver abandons a pending binding without any automatic second attempt',async()=>{
  const resolution=Promise.withResolvers<never>();
  const hooks={resolve:vi.fn(()=>resolution.promise),text:vi.fn()};
  const driver=new AcpLocalAgentDriver(hooks);
  const intent={runId:'fixture-pending',idempotencyKey:'fixture-pending:start',prompt:'synthetic waiting'};
  const started=driver.start(intent);
  const refused=expect(started).rejects.toThrow(/未确认/);
  expect(hooks.resolve).toHaveBeenCalledTimes(1);
  await driver.close();
  await refused;
  await expect(driver.start(intent)).rejects.toThrow();
  expect(hooks.resolve).toHaveBeenCalledTimes(1);
});
