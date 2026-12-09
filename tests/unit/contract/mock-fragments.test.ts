import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {Ledger} from '../../helpers/server/data/index.ts';
import type {Inbound} from '../../../packages/protocol/src/index.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';

const owner={tenant:'test',actor:'owner'};
const event={channel:'slack',installation:'slack-fixture',thread:'channel:1',messageId:'first',text:'fragment one'} as const;
const scope={tenant:owner.tenant,channel:event.channel,installation:event.installation};

test('same-thread mock fragments survive restart, coalesce within the hard window and reject direct replay',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-im-fragments-')),file=join(dir,'ledger.sqlite');
  let now=1000,db=new Ledger(file,()=>now);
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const first=db.bufferMockFragment(owner,event);
  assert.equal(first.dueAt,2500);assert.equal(first.taskId,null);
  assert.equal(db.receipts(owner,'accepted').length,0);
  assert.equal(db.bufferMockFragment(owner,event).duplicate,true);
  assert.throws(()=>db.bufferMockFragment(owner,{...event,text:'different'}),/片段标识/);
  db.close();db=new Ledger(file,()=>now);
  const second={...event,messageId:'second',text:'fragment two'};
  now=2100;
  const group=db.bufferMockFragment(owner,second);
  assert.equal(group.groupId,first.groupId);
  assert.equal(group.dueAt,3000);
  assert.equal(db.flushMockFragments(),0);
  assert.throws(()=>db.receive(owner,event,'preview-mock',undefined,true),/片段暂存/);
  const conflicting={...owner,actor:'elsewhere'};
  assert.throws(()=>db.bufferMockFragment(conflicting,second),/片段标识/);
  const parallel=db.bufferMockFragment(owner,{...event,messageId:'third',thread:'channel:2',text:'separate thread'});
  assert.notEqual(parallel.groupId,group.groupId);
  now=3000;
  assert.equal(db.flushMockFragments(90_000),1);
  const settled=db.bufferMockFragment(owner,second);
  assert.ok(settled.taskId);
  const task=db.get(owner,settled.taskId);
  assert.equal(task?.text,'fragment one\nfragment two');
  assert.equal(task?.approval?.state,'pending');
  assert.equal(db.receipts(owner,'accepted').length,1);
  assert.equal(db.flushMockFragments(),0);
  now=3600;
  assert.equal(db.flushMockFragments(),1);
  assert.equal(db.receipts(owner,'accepted').length,2);
});

test('an independently admitted source message cannot be staged as a fragment',t=>{
  const db=new Ledger(':memory:');t.after(()=>db.close());
  const plane=new ControlPlane(db,new MockDriver(),'preview-mock');
  assert.ok(plane.receiveExternal(scope,owner,event,()=>true));
  assert.throws(()=>db.bufferMockFragment(owner,event),/已直连接单/);
  assert.throws(()=>plane.receiveExternal(scope,owner,{...event,messageId:'rundo:fragment:forged'},()=>true),/仅用于内部/);
  for(const channel of ['telegram','cli'] as const){
    const wrong:Inbound={...event,channel,messageId:'wrong'};
    assert.throws(()=>db.bufferMockFragment(owner,wrong),/格式或长度无效/);
  }
});
