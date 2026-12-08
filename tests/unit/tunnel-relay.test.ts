import {expect,it,vi} from 'vitest';
import {tunnelRelay} from '../../apps/cli/src/daemon/tunnel-relay.ts';

const command={v:1 as const,seq:1,kind:'TASK_DISPATCH' as const,nodeId:'node',leaseId:'lease',taskId:'task'};

it('resumes a lost SSE stream from the applied cursor and replays only the sealed POST',async()=>{
  const stop=new AbortController(),cursors:number[]=[];
  const post=vi.fn().mockRejectedValueOnce(new Error('synthetic lost ACK')).mockImplementationOnce(async(events)=>{
    stop.abort();return {acceptedThrough:events.at(-1).seq};
  });
  const apply=vi.fn(async()=> 'accepted' as const);
  const relay=tunnelRelay({
    async *stream(after){
      cursors.push(after);
      if(after===0){yield command;throw new Error('synthetic lost SSE');}
    },post,
  },{lastCommand:0,lastEvent:0,apply});
  await relay.run(stop.signal);
  expect(relay.lastCommand).toBe(1);
  expect(apply).toHaveBeenCalledOnce();
  expect(cursors).toContain(1);
  expect(post).toHaveBeenCalledTimes(2);
  expect(post.mock.calls[0][0]).toBe(post.mock.calls[1][0]);
  await expect(relay.run(stop.signal)).rejects.toThrow();
});

it('does not invoke an ambiguous local command again or advance a lost local receipt',async()=>{
  const stop=new AbortController(),apply=vi.fn(async()=>{throw new Error('synthetic failure after invocation');});
  const stream=vi.fn(async function*(){yield command;});
  const post=vi.fn();
  const relay=tunnelRelay({stream,post},{lastCommand:0,lastEvent:0,apply});
  await expect(relay.run(stop.signal)).rejects.toThrow('synthetic failure');
  expect(relay.lastCommand).toBe(0);
  expect(apply).toHaveBeenCalledOnce();
  expect(stream).toHaveBeenCalledOnce();
  expect(post).not.toHaveBeenCalled();
});
