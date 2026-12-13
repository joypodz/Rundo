import {expect,it,vi} from 'vitest';
import {createOutputHints,streamRuntimeOutput,waitForChatTail} from '../../apps/server/src/session/output-stream.ts';

it('does not miss a commit during a batch read or poll unrelated tasks, and always tears down the wait',async()=>{
  vi.useFakeTimers();
  const bus=createOutputHints(),controller=new AbortController(),off=vi.fn();
  const observed={...bus,forTask:(id:string)=>(notify:()=>void)=>{
    const release=bus.forTask(id)(notify);
    return ()=>{release();off(id);};
  }};
  const wait=(read:()=>Promise<number>)=>waitForChatTail(observed,['a','b'],controller.signal,read,x=>x===0);
  try{
    const gate=Promise.withResolvers<number>();
    const during=vi.fn().mockImplementationOnce(()=>gate.promise).mockResolvedValue(1);
    const read=wait(during);
    bus.publish('b');bus.publish('a');gate.resolve(0);
    expect(await read).toBe(1);expect(during).toHaveBeenCalledTimes(2);
    const missed=vi.fn().mockResolvedValueOnce(0).mockResolvedValue(2);
    const fallback=wait(missed);
    bus.publish('other');
    await vi.advanceTimersByTimeAsync(1499);
    expect(missed).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(await fallback).toBe(2);
    const last=vi.fn(async()=>0),cancelled=wait(last);
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({name:'AbortError'});
    await expect(wait(last)).rejects.toMatchObject({name:'AbortError'});
    expect(last).toHaveBeenCalledOnce();expect(off).toHaveBeenCalledTimes(8);
    expect(vi.getTimerCount()).toBe(0);
  }finally{controller.abort();vi.useRealTimers();}
});

it('coalesces overlapping task notifications, ignores unrelated traffic and checks again after a missed wake',async()=>{
  vi.useFakeTimers();
  const controller=new AbortController(),bus=createOutputHints();
  const release=vi.fn(),first=Promise.withResolvers<void>();
  let state='running',available=0,concurrent=0;
  const read=vi.fn(async(after:number)=>{
    expect(++concurrent).toBe(1);
    const before=available;
    try{
      if(!before)await first.promise;
      return {state,chunks:after<before?[{seq:before,messageId:'message',text:'chunk-'+before}]:[]};
    }finally{concurrent--;}
  });
  const reader=streamRuntimeOutput(0,controller.signal,read,release,bus.forTask('one')).getReader();
  try{
    const packet=reader.read();
    for(let i=0;i<1000;i++)bus.publish('one');
    expect(read).toHaveBeenCalledTimes(1);
    available=1;first.resolve();
    expect(new TextDecoder().decode((await packet).value)).toContain('chunk-1');
    expect(read).toHaveBeenCalledTimes(2);
    const later=reader.read();
    for(let i=0;i<20000;i++)bus.publish('other');
    await vi.advanceTimersByTimeAsync(2000);
    expect(read.mock.calls.length).toBeLessThan(13);
    available=2;
    await vi.advanceTimersByTimeAsync(300);
    expect(new TextDecoder().decode((await later).value)).toContain('chunk-2');
    state='succeeded';bus.publish('one');
    expect((await reader.read()).done).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    const stopped=read.mock.calls.length;
    bus.publish('one');controller.abort();
    await vi.advanceTimersByTimeAsync(3000);
    expect(read.mock.calls.length).toBe(stopped);
    expect(release).toHaveBeenCalledTimes(1);
  }finally{
    first.resolve();controller.abort();await reader.cancel();vi.useRealTimers();
  }
});

it('applies backpressure on matching events, and removes only the cancelled listener',async()=>{
  vi.useFakeTimers();
  const bus=createOutputHints(),controller=new AbortController(),release=vi.fn();
  const read=vi.fn(async(after:number)=>({state:'running',chunks:[{seq:after+1,messageId:'message',text:'test'}]}));
  const spy=vi.fn(),off=bus.forTask('one')(spy);
  const reader=streamRuntimeOutput(0,controller.signal,read,release,bus.forTask('one')).getReader();
  try{
    await vi.advanceTimersByTimeAsync(50);
    for(let i=0;i<100;i++){bus.publish('one');await vi.advanceTimersByTimeAsync(5);}
    expect(read).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledTimes(100);
    await reader.cancel();bus.publish('one');
    expect(spy).toHaveBeenCalledTimes(101);
    off();off();
    bus.publish('one');
    expect(spy).toHaveBeenCalledTimes(101);
    expect(release).toHaveBeenCalledTimes(1);
  }finally{off();controller.abort();await reader.cancel();vi.useRealTimers();}
});

it('previews at the sealed cursor without mutating the resume token or duplicating an unchanged suffix',async()=>{
  vi.useFakeTimers();
  const signal=new AbortController(),release=vi.fn();
  let text='可见',sealed=false;
  const read=vi.fn(async(after:number)=>({state:sealed?'succeeded':'running',
    chunks:sealed?[{seq:after+1,messageId:'a',text}]:[],preview:text}));
  const reader=streamRuntimeOutput(96,signal.signal,read,release).getReader();
  const packet=async()=>new TextDecoder().decode((await reader.read()).value);
  try{
    expect(await packet()).toBe('event: preview\ndata: {"after":96,"text":"可见"}\n\n');
    const second=packet();
    await vi.advanceTimersByTimeAsync(1000);
    text+='更新';await vi.advanceTimersByTimeAsync(100);
    expect(await second).toBe('event: preview\ndata: {"after":96,"text":"可见更新"}\n\n');
    sealed=true;
    const final=packet();await vi.advanceTimersByTimeAsync(100);
    expect(await final).toMatch(/^id: 97\nevent: output\ndata: .*可见更新/);
    expect(read.mock.calls.every(([cursor])=>cursor===96)).toBe(true);
    expect((await reader.read()).done).toBe(true);
    expect(release).toHaveBeenCalledOnce();
  }finally{signal.abort();await reader.cancel();vi.useRealTimers();}
});
