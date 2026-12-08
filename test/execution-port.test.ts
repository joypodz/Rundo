import assert from 'node:assert/strict';
import test from 'node:test';
import {Ledger,type ExecutionRepository} from '../packages/db/src/index.ts';
import {ExecutionWorker} from '../apps/server/src/execution-worker.ts';
import {MockDriver} from '../tests/helpers/agent-drivers/in-memory-driver.ts';

const who={tenant:'test',actor:'owner'};
test('worker waits for asynchronous durable begin before calling the execution provider',async t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const {task}=db.receive(who,{channel:'cli',installation:'test',thread:'test',messageId:'test',text:'fixture'},'mock');
  let commit!:()=>void,noticed!:()=>void;
  const gate=new Promise<void>(resolve=>{commit=resolve;});
  const entry=new Promise<void>(resolve=>{noticed=resolve;});
  const port:ExecutionRepository={
    get:async(...args)=>db.get(...args),expireApproval:async(...args)=>db.expireApproval(...args),
    begin:async(...args)=>{noticed();await gate;return db.begin(...args);},
    attach:async(...args)=>db.attach(...args),claimRecoveryProbe:async(...args)=>db.claimRecoveryProbe(...args),deferRecovery:async(...args)=>db.deferRecovery(...args),
    clearRecovery:async(...args)=>db.clearRecovery(...args),finish:async(...args)=>db.finish(...args),
    flagCancel:async(...args)=>db.flagCancel(...args),claimMockSteer:async(...args)=>db.claimMockSteer(...args),
    settleMockSteer:async(who,task,id,state)=>db.settleMockSteer(who,task,id,state),
  };
  const driver=new MockDriver(),worker=new ExecutionWorker(port,driver,'mock');
  const work=worker.tick(who,task.id);
  await entry;
  assert.equal(driver.starts,0);
  commit();
  assert.equal((await work)?.state,'running');
  assert.equal(driver.starts,1);
  assert.equal((await worker.cancel(who,task.id))?.state,'cancel_requested');
});
