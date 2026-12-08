import {expect,it,vi} from 'vitest';
import {tunnelBatchSender,tunnelOutbox} from '../../apps/cli/src/daemon/tunnel-outbox.ts';

it('coalesces at 50ms and retains the exact unacknowledged batch across reconnect',async()=>{
  let now=100;
  const outbox=tunnelOutbox(5,()=>now);
  expect(outbox.readyIn()).toBeUndefined();
  expect(outbox.put({kind:'accepted',taskId:'task'})).toBe(6);
  expect(outbox.readyIn()).toBe(50);
  now=149;expect(outbox.ready()).toBeUndefined();expect(outbox.readyIn()).toBe(1);
  now=150;
  const first=outbox.ready()!;
  expect(first).toEqual([{seq:6,kind:'accepted',taskId:'task'}]);
  const post=vi.fn()
    .mockRejectedValueOnce(new Error('synthetic lost response'))
    .mockResolvedValueOnce({acceptedThrough:6})
    .mockResolvedValueOnce({acceptedThrough:7});
  const sender=tunnelBatchSender(outbox,post);
  await expect(sender.flush()).rejects.toThrow('synthetic lost response');
  expect(outbox.put({kind:'finished',taskId:'task'})).toBe(7);
  expect(outbox.ready()).toBe(first);
  expect(outbox.acknowledge(first,7)).toBe(false);
  const retry=sender.flush();
  expect(sender.flush()).toBe(retry);
  expect(await retry).toBe(true);
  expect(post.mock.calls[0][0]).toBe(post.mock.calls[1][0]);
  now=200;expect(await sender.flush()).toBe(true);
  expect(post.mock.calls[2][0]).toEqual([{seq:7,kind:'finished',taskId:'task'}]);
});

it('ends disconnected replay at three minutes without renumbering on clock rollback',()=>{
  let now=10;
  const outbox=tunnelOutbox(0,()=>now);
  outbox.put({kind:'accepted',taskId:'task'});
  now=60;const frozen=outbox.ready()!;
  now=180_010;
  expect(()=>outbox.ready()).toThrow();
  now=20;
  expect(outbox.acknowledge(frozen,1)).toBe(false);
  expect(()=>outbox.put({kind:'accepted',taskId:'task'})).toThrow();
});

it('wakes immediately when a batch fills without moving its first deadline',()=>{
  let now=0;
  const outbox=tunnelOutbox(0,()=>now);
  outbox.put({kind:'accepted',taskId:'task'});
  now=12;
  for(let i=1;i<15;i++)outbox.put({kind:'accepted',taskId:'task'});
  expect(outbox.readyIn()).toBe(38);
  outbox.put({kind:'accepted',taskId:'task'});
  expect(outbox.readyIn()).toBe(0);
  expect(outbox.ready()).toHaveLength(16);
});
