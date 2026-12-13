import {expect,it,vi} from 'vitest';
import {localReceiptQueue} from '../../packages/core/src/session/receipts.ts';
import {notifyCommitted} from '../../apps/server/src/runtime/receipt-observers.ts';

it('orders each run without making unrelated stops wait for blocked output',async()=>{
  const db=localReceiptQueue(),events:string[]=[],gate=Promise.withResolvers<void>();
  db.append('A',async()=>{events.push('text');await gate.promise;});
  const final=db.commit('A',async()=>{events.push('final');});
  await db.commit('B',async()=>{events.push('stop');});
  expect(events).toEqual(['text','stop']);
  gate.resolve();await final;await db.drain();
  expect(events).toEqual(['text','stop','final']);
  expect(db.suspended).toBe(false);
});
it('fences later records of a failed run without dropping another run’s accounting or result',async()=>{
  const db=localReceiptQueue(),gate=Promise.withResolvers<void>();
  const afterFault=vi.fn(async()=>{}),persisted:string[]=[];
  db.append('A',async()=>{await gate.promise;});
  db.append('A',async()=>{throw Error('lost receipt');},true);
  db.append('A',afterFault);
  const final=db.commit('A',afterFault);
  const snapshot=db.accounting().then(()=>persisted.push('settled'));
  await db.commit('B',async()=>{persisted.push('B');});
  expect(persisted).toEqual(['B']);
  gate.resolve();await snapshot;await expect(final).rejects.toThrow('未确认');
  expect(db.suspended&&db.failed('A')&&!db.failed('B')).toBe(true);
  db.append('A',afterFault);
  db.append('C',async()=>{persisted.push('C');},true);
  await db.drain();
  expect(persisted).toEqual(['B','settled','C']);
  expect(afterFault).not.toHaveBeenCalled();
});
it('waits for every earlier usage receipt, including a cost behind unrelated work on its own run',async()=>{
  const db=localReceiptQueue(),gates=[Promise.withResolvers<void>(),Promise.withResolvers<void>()];
  const order:string[]=[];
  for(const [i,gate] of gates.entries()){
    const id=String(i);
    db.append(id,async()=>{await gate.promise;});
    db.append(id,async()=>{order.push(id);},true);
  }
  const ready=db.accounting().then(()=>order.push('ok'));
  gates[1]!.resolve();await db.commit('1',async()=>{});
  expect(order).toEqual(['1']);
  gates[0]!.resolve();await ready;
  expect(order).toEqual(['1','0','ok']);
});
it('does not treat notifications of already committed evidence as a second decision',async()=>{
  const queue=localReceiptQueue(),observer=vi.fn(()=>{throw Error('diagnostic failed');});
  queue.append('A',async()=>notifyCommitted(observer));
  queue.append('A',async()=>notifyCommitted(async()=>{throw Error('observer failed');}));
  const commit=vi.fn(async()=>{});
  await queue.commit('A',commit);await queue.drain();
  expect(observer).toHaveBeenCalledOnce();
  expect(commit).toHaveBeenCalledOnce();
  expect(queue.suspended).toBe(false);
});
