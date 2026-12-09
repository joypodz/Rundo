import {lstat,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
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
    expect(driver.capabilities.cancellation).toBe(true);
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

it.each(['cancel','foreign-cancel','background-cancel'])('does not report cancellation until the original foreground confirms it (%s)',async mode=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-cancel-')));
  const executable=await realpath(process.execPath),peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const hooks={
    resolve:vi.fn(async()=>({agent:{executable,cwd:root,args:[peer,mode]},grant:{owner:'owner',workspace:'fixture',root},authorize:()=>true})),
    text:vi.fn(),
    reconcileResult:vi.fn(async()=>({state:'cancelled' as const})),
  };
  const driver=new AcpLocalAgentDriver(hooks);
  const intent={runId:'fixture-task',idempotencyKey:'fixture-task:start',prompt:'synthetic approved text'};
  try{
    const {externalId}=await driver.start(intent);
    await vi.waitFor(()=>expect(hooks.text).toHaveBeenCalledTimes(1));
    await expect(driver.requestCancel(externalId,'other:cancel')).rejects.toThrow();
    await Promise.all([driver.requestCancel(externalId,'fixture-task:cancel'),driver.requestCancel(externalId,'fixture-task:cancel')]);
    expect(await driver.getStatus(externalId)).toEqual({state:'running'});
    if(mode==='cancel'){
      await vi.waitFor(async()=>expect(await driver.getStatus(externalId)).toEqual({state:'cancelled'}));
      expect(hooks.reconcileResult).toHaveBeenCalledExactlyOnceWith(intent,{foregroundEnded:true,stopReason:'cancelled'},undefined);
    }else{
      await vi.waitFor(async()=>await expect(driver.getStatus(externalId)).rejects.toThrow());
      if(mode==='background-cancel')expect(hooks.reconcileResult).toHaveBeenCalledExactlyOnceWith(intent,{foregroundEnded:true,stopReason:'unknown'},undefined);
      else expect(hooks.reconcileResult).not.toHaveBeenCalled();
    }
  }finally{
    await driver.close();
    await rm(root,{recursive:true,force:true});
  }
});

it.each(['denied','revoked','closed','committed'] as const)('gates actual stdio process creation on its last durable authorization (%s)',async scenario=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-launch-')));
  const executable=await realpath(process.execPath),peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const grant={owner:'owner',workspace:'fixture',root};
  const intent={runId:'launch-task',idempotencyKey:'launch-task:start',prompt:'synthetic approved text'};
  const marker=join(root,'spawned'),preload=join(root,'mark-spawn.mjs');
  await writeFile(preload,'import {writeFileSync} from "node:fs";writeFileSync('+JSON.stringify(marker)+',"started");');
  const observed=Promise.withResolvers<void>(),proceed=Promise.withResolvers<boolean>();
  let live=true;
  const commitLaunch=vi.fn(async(_signal:AbortSignal)=>{
    // Cannot touch stdio, even initialize, while the durable launch grant is undecided.
    observed.resolve();
    return proceed.promise;
  });
  const driver=new AcpLocalAgentDriver({
    async resolve(){return {agent:{executable,cwd:root,args:['--import',preload,peer,'ready',intent.idempotencyKey]},grant,
      authorize:()=>live,commitLaunch};},
    text(){},
  });
  try{
    const launch=driver.start(intent);
    void launch.catch(()=>{});
    await Promise.race([observed.promise,launch.then(()=>{throw Error('started before committing launch');})]);
    await expect(lstat(marker)).rejects.toMatchObject({code:'ENOENT'});
    if(scenario==='closed'){
      await driver.close();
      expect(commitLaunch.mock.calls[0]?.[0].aborted).toBe(true);
    }
    live=scenario!=='revoked';
    proceed.resolve(scenario!=='denied');
    if(scenario==='committed'){
      await expect(launch).resolves.toEqual({externalId:expect.any(String)});
      await expect(lstat(marker)).resolves.toBeDefined();
    }else{
      await expect(launch).rejects.toThrow(/未确认/);
      await expect(lstat(marker)).rejects.toMatchObject({code:'ENOENT'});
      await expect(driver.start(intent)).rejects.toThrow(/不自动重试/);
    }
    expect(commitLaunch).toHaveBeenCalledTimes(1);
  }finally{
    proceed.resolve(false);
    await driver.close();
    await rm(root,{recursive:true,force:true});
  }
});
