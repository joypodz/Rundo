import {expect,it,vi} from 'vitest';
import {tunnelRelay} from '../../apps/cli/src/daemon/tunnel-relay.ts';

import {tunnelClient,TunnelAuthorizationError} from '../../apps/cli/src/daemon/sse-post-client.ts';

const command={v:1 as const,seq:1,kind:'TASK_DISPATCH' as const,nodeId:'node',leaseId:'lease',taskId:'task'};

it('resumes a lost SSE stream from the applied cursor and replays only the sealed POST',async()=>{
  const stop=new AbortController(),cursors:number[]=[];
  const post=vi.fn().mockRejectedValueOnce(new Error('synthetic lost ACK')).mockImplementationOnce(async(events)=>{
    stop.abort();return {acceptedThrough:events.at(-1)!.seq};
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

it.skipIf(process.platform==='win32')('refuses an uncertain command after closing and reopening its private journal',async()=>{
  const {mkdtemp,realpath,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {openRelayJournal}=await import('../../apps/cli/src/daemon/tunnel-journal.ts');
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-relay-uncertain-')));
  const path=join(root,'relay.json');
  const stream=vi.fn(async function*(){yield command;});
  const post=vi.fn();
  const apply=vi.fn(async()=>{throw Error('synthetic approval possibly applied');});
  try{
    const j1=await openRelayJournal(path,'synthetic scope');
    try{
      await expect(tunnelRelay({stream,post},{lastCommand:0,lastEvent:0,journal:j1,apply}).run(new AbortController().signal)).rejects.toThrow('possibly applied');
    }finally{j1.close();}
    const j2=await openRelayJournal(path,'synthetic scope');
    try{
      expect(j2.previous).toMatchObject({lastCommand:0,commandInFlight:true});
      expect(()=>tunnelRelay({stream,post},{lastCommand:0,lastEvent:0,journal:j2,apply})).toThrow('未自动重派');
      expect(apply).toHaveBeenCalledTimes(1);
      expect(post).not.toHaveBeenCalled();
    }finally{j2.close();}
    await expect(openRelayJournal(path,'different scope')).rejects.toThrow();
  }finally{await rm(root,{recursive:true,force:true});}
});

it.skipIf(process.platform==='win32')('recovers the approved read-only watch without invoking the command again',async()=>{
  const {mkdtemp,realpath,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {openRelayJournal}=await import('../../apps/cli/src/daemon/tunnel-journal.ts');
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-relay-watch-')));
  const file=join(root,'relay.json');
  const apply=vi.fn(async()=> 'accepted' as const);
  const go=async(after:number,signal?:AbortSignal)=>{
    // A resumed stream is kept open without emitting a new command or replacing the exact receipt.
    if(signal?.aborted)return;
    await new Promise<void>(resolve=>signal?.addEventListener('abort',()=>resolve(),{once:true}));
    expect(after).toBeLessThanOrEqual(1);
  };
  const cursors:number[]=[];
  const stream=async function*(after:number,signal?:AbortSignal){
    cursors.push(after);if(after===0)yield command;
    await go(after,signal);
  };
  const first=new AbortController(),second=new AbortController();
  try{
    const j1=await openRelayJournal(file,'synthetic scope');
    try{
      const post=vi.fn(async (events:readonly {seq:number;kind:string}[])=>{
        if(events.some((event:{kind:string})=>event.kind==='running'))first.abort();
        return {acceptedThrough:events.at(-1)!.seq};
      });
      await tunnelRelay({stream,post},{lastCommand:0,lastEvent:0,journal:j1,apply,
        observe:()=>async()=> 'running' as const}).run(AbortSignal.any([first.signal,AbortSignal.timeout(3000)]));
      expect(first.signal.aborted).toBe(true);
    }finally{j1.close();}
    const j2=await openRelayJournal(file,'synthetic scope');
    try{
      expect(j2.previous?.watching).toMatchObject([{running:true,command}]);
      const post=vi.fn(async (events:readonly {seq:number;kind:string}[])=>{
        if(events.some((event:{kind:string})=>event.kind==='succeeded'))second.abort();
        return {acceptedThrough:events.at(-1)!.seq};
      });
      await tunnelRelay({stream,post},{lastCommand:0,lastEvent:0,journal:j2,apply,
        observe:()=>async()=> 'succeeded' as const}).run(AbortSignal.any([second.signal,AbortSignal.timeout(3000)]));
      expect(second.signal.aborted).toBe(true);
      expect(cursors).toEqual([0,1]);
      expect(apply).toHaveBeenCalledTimes(1);
      expect(post.mock.calls.flatMap(call=>call[0]).map(x=>x.kind)).toEqual(['succeeded']);
    }finally{j2.close();}
  }finally{await rm(root,{recursive:true,force:true});}
});

it.skipIf(process.platform==='win32')('fences two open journal handles before either can repeat a command',async()=>{
  const {mkdtemp,realpath,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {openRelayJournal}=await import('../../apps/cli/src/daemon/tunnel-journal.ts');
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-relay-race-')));
  const file=join(root,'relay.json');
  const a=await openRelayJournal(file,'synthetic scope');
  const b=await openRelayJournal(file,'synthetic scope');
  const hold=Promise.withResolvers<void>();
  try{
    const applied=Promise.withResolvers<void>();
    const apply=vi.fn(async()=>{applied.resolve();await hold.promise;throw Error('synthetic ambiguous completion');});
    const never=vi.fn(async()=> 'accepted' as const);
    const transport={async *stream(){yield command;},post:vi.fn()};
    const first=tunnelRelay(transport,{lastCommand:0,lastEvent:0,journal:a,apply}).run(new AbortController().signal);
    void first.catch(()=>{});
    await applied.promise;
    try{
      await expect(tunnelRelay(transport,{lastCommand:0,lastEvent:0,journal:b,apply:never}).run(new AbortController().signal)).rejects.toThrow();
      expect(never).not.toHaveBeenCalled();
    }finally{hold.resolve();await expect(first).rejects.toThrow('synthetic ambiguous completion');}
  }finally{a.close();b.close();await rm(root,{recursive:true,force:true});}
});

it.each(['stream','events'])('halts without retry when the server denies the lease on %s',async denied=>{
  const calls:string[]=[];
  const request:typeof fetch=async(input,options)=>{
    const path=new URL(String(input)).pathname;
    calls.push(path);
    if(path.endsWith('/'+denied))return new Response(null,{status:denied==='events'?403:401});
    // Keep the stream open after the sole command so the POST rejection drives shutdown.
    const stream=new ReadableStream<Uint8Array>({start(controller){
      controller.enqueue(new TextEncoder().encode('id: 1\nevent: command\ndata: '+JSON.stringify(command)+'\n\n'));
      options?.signal?.addEventListener('abort',()=>controller.close(),{once:true});
    }});
    return new Response(stream,{headers:{'content-type':'text/event-stream'}});
  };
  const apply=vi.fn(async()=> 'accepted' as const);
  const relay=tunnelRelay(tunnelClient('https://fixture.invalid',command,'a'.repeat(64),request),
    {lastCommand:0,lastEvent:0,apply});
  await expect(relay.run(AbortSignal.timeout(2000))).rejects.toBeInstanceOf(TunnelAuthorizationError);
  expect(calls).toEqual(denied==='stream'?['/api/tunnel/stream']:['/api/tunnel/stream','/api/tunnel/events']);
  expect(apply).toHaveBeenCalledTimes(denied==='stream'?0:1);
});
