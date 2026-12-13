import {it,expect,vi} from 'vitest';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {directoryLab} from '../helpers/runtime-proof/directory.ts';
import {visiblePrefix,updatesWithTicks,visibleTextFrames} from '../../packages/agent-drivers/src/node/visible-text.ts';

it('separates execution from output retention and drops all raw or thought content before storage',async()=>{
  const lab=await directoryLab();
  const s=await lab.start({...lab.config,additionalAgents:undefined,agent:{...lab.config.agent,
    args:[fileURLToPath(new URL('../helpers/runtime-proof/many-frames.mjs',import.meta.url))]}});
  try{
    for(const [text,expected,incomplete] of [['tiny','片'.repeat(2048),false],
      ['bytes','开头'+'文'.repeat(Math.floor((32000-6)/3)),true],['messages','X'.repeat(128),true]] as const){
      const {task}=await (await s.call('',{messageId:randomUUID(),text})).json();
      expect((await s.approve(task.id)).ok).toBe(true);
      await vi.waitFor(async()=>{
        await s.runtime.pump();
        expect((await s.get('/'+task.id)).task.state).toBe('succeeded');
      },{timeout:6000});
      const current=await s.get('/'+task.id);
      expect(current.task.outputIncomplete??false).toBe(incomplete);
      if(incomplete)expect((await s.get('/'+task.id+'/output?after=128&review=1')).review).toBeUndefined();
      let result='',after=0;
      for(let i=0;i<4;i++){
        const page=await s.get('/'+task.id+'/output?after='+after);
        expect(page.incomplete??false).toBe(incomplete);
        result+=page.chunks.map((c:{text:string})=>c.text).join('');
        after=page.nextAfter;
        if(page.chunks.length<32)break;
      }
      expect(result.length).toBe(expected.length);
      expect(result===expected).toBe(true);
      if(text==='tiny')expect(after).toBeLessThan(32);
      expect(JSON.stringify(await s.get('/'+task.id+'/timeline'))).not.toMatch(/SYNTHETIC|tool-key/);
      expect(JSON.stringify(lab.db.prepare('SELECT * FROM runtime_output').all())).not.toMatch(/SECRET|tail-after-limit/);
    }
  }finally{await s.close();await lab.close();}
},20000);

it('clips only at UTF-8 character boundaries and checks even a busy stream',async()=>{
  expect(visiblePrefix('a🧩b',4)).toBe('a');
  expect(visiblePrefix('a🧩b',5)).toBe('a🧩');
  expect(visiblePrefix('中',2)).toBe('');
  let time=0,reads=0;
  const next=updatesWithTicks(async()=>++reads,()=>time);
  expect(await next(true)).toEqual({kind:'frame',event:1});
  time=101;
  expect(await next(true)).toEqual({kind:'check'});
  expect(await next(true)).toEqual({kind:'frame',event:2});
});

it('holds one outstanding ACP read through idle ticks, even when a response races the timer',async()=>{
  vi.useFakeTimers();
  try{
    let reads=0,now=0;
    const task=Promise.withResolvers<string>();
    const next=updatesWithTicks(()=>{reads++;return task.promise;},()=>now);
    for(let i=0;i<25;i++){
      const result=next(true);now+=100;
      await vi.advanceTimersByTimeAsync(100);
      expect(await result).toEqual({kind:'check'});
    }
    task.resolve('one');await task.promise;
    expect(await next(true)).toEqual({kind:'frame',event:'one'});
    expect(reads).toBe(1);expect(vi.getTimerCount()).toBe(0);
  }finally{vi.useRealTimers();}
});

it('leaves room for the end of a slow single message and bounds pressure from many separate messages',()=>{
  let now=0;
  const frames:string[]=[];
  const incomplete=vi.fn();
  const stream=visibleTextFrames(frame=>frames.push(frame.text),()=>now,incomplete);
  for(let i=0;i<900;i++){
    stream.push('one','字');now+=1001;stream.tick();
    if(i===0)expect(frames).toEqual(['字']);
  }
  stream.flush();
  expect(frames.join('')).toBe('字'.repeat(900));
  expect(frames.length).toBeLessThanOrEqual(128);
  expect(incomplete).not.toHaveBeenCalled();
  const write=vi.fn(),many=visibleTextFrames(write,()=>now,incomplete);
  for(let i=0;i<32000;i++)many.push('id-'+i,'片');
  many.flush();
  expect(write).toHaveBeenCalledTimes(128);
  expect(write.mock.lastCall?.[0]).toEqual({text:'片',messageId:'id-127'});
  expect(incomplete).toHaveBeenCalledOnce();
});

it('preserves split emoji only in their own message and never emits malformed text or a suffix after a gap',()=>{
  for(const [last,target,expected,cut] of [
    ['\uDDE9好','one','始🧩好',false],
    ['\uDDE9好','two','始',true],
    ['X','one','始',true],
    ['','one','始',true],
    ['\uDDE9\u0000被过滤','one','始🧩',true],
  ] as const){
    const frames:string[]=[],warn=vi.fn();
    const text=visibleTextFrames(f=>frames.push(f.text),()=>0,warn);
    text.push('one','始\uD83E');text.push(target,last);text.flush();
    if(cut)text.push('last','不应保留');
    text.flush();
    expect(frames.join('')).toBe(expected);
    expect(warn).toHaveBeenCalledTimes(Number(cut));
  }
});
