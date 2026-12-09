import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {Ledger} from '../helpers/server/data/index.ts';
import {createLocalAcpWorker} from '../../apps/server/src/runtime/local-acp-worker.ts';

it('an approved SQLite task reaches the real SDK worker without granting execution to another owner',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-worker-ledger-')));
  const executable=await realpath(process.execPath),peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const driverId='local-acp',who={tenant:'fixture',actor:'owner'};
  const ledger=new Ledger(':memory:');
  const {task}=ledger.receive(who,{channel:'cli',installation:'fixture',thread:'local',messageId:randomUUID(),
    text:'synthetic approved text'},driverId,60_000);
  const bind=vi.fn(async()=>({agent:{executable,cwd:root,args:[peer,'ready',task.id+':start']},
    grant:{owner:who.actor,workspace:'fixture',root},current:()=>true}));
  const onText=vi.fn();
  const {worker,close}=createLocalAcpWorker(ledger,driverId,{bind,onText});
  try{
    expect((await worker.tick(who,task.id))?.state).toBe('queued');
    expect(await worker.tick({...who,actor:'other'},task.id)).toBeUndefined();
    expect(bind).not.toHaveBeenCalled();
    const approval=task.approval!;
    ledger.decideApproval(who,task.id,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});
    expect((await worker.tick(who,task.id))?.state).toBe('running');
    await vi.waitFor(()=>expect(onText).toHaveBeenCalledTimes(1));
    expect((await worker.tick(who,task.id))?.state).toBe('running');
    expect(bind).toHaveBeenCalledTimes(1);
  }finally{await close();ledger.close();await rm(root,{recursive:true,force:true});}
});

it('revocation while resolving a binding blocks ACP admission',async()=>{
  const ledger=new Ledger(':memory:'),who={tenant:'fixture',actor:'owner'},driverId='local-acp';
  const {task}=ledger.receive(who,{channel:'cli',installation:'fixture',thread:'local',messageId:randomUUID(),
    text:'synthetic approved text'},driverId,60_000);
  const approval=task.approval!;
  ledger.decideApproval(who,task.id,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});
  const pending=Promise.withResolvers<void>(),current=vi.fn(()=>true);
  const bind=vi.fn(async()=>{
    await pending.promise;
    return {agent:{executable:'fixture-not-launched',cwd:'/fixture',args:[]},
      grant:{owner:who.actor,workspace:'fixture',root:'/fixture'},current};
  });
  const {worker,close}=createLocalAcpWorker(ledger,driverId,{bind,onText:vi.fn()});
  try{
    const ticking=worker.tick(who,task.id);
    await vi.waitFor(()=>expect(bind).toHaveBeenCalledTimes(1));
    ledger.flagCancel(who,task.id);
    pending.resolve();
    expect((await ticking)?.externalId).toBeNull();
    expect(current).not.toHaveBeenCalled();
  }finally{pending.resolve();await close();ledger.close();}
});
