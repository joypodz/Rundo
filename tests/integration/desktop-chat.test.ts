import {describe,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {directoryLab,origin} from '../helpers/runtime-proof/directory.ts';
import {desktopChatSession} from '../../apps/server/src/runtime/desktop-chat.ts';
import {desktopRequest,type DesktopChatRequest} from '../../packages/core/src/session/desktop.ts';

describe('paired desktop chat',()=>{
  it('limits wire commands to typed references, exact review and bounded text and offsets',()=>{
    const ref='1'.repeat(32);
    expect(desktopRequest({type:'chat-submit',ref,text:'  hello  '})).toEqual({type:'chat-submit',ref,text:'hello'});
    for(const data of [
      {type:'chat-submit',ref,text:'字'.repeat(2001)}, {type:'chat-submit',ref,text:'hi\0'},
      {type:'chat-submit',ref,text:'hi',approve:true}, {type:'chat-read',ref,after:0,offset:32001},
      {type:'chat-read',ref,after:129,offset:0}, {type:'chat-approve',ref,review:randomUUID(),confirmAccess:'full'},
    ])expect(desktopRequest(data)).toBeUndefined();
  });

  it('returns long visible output losslessly, in bounded frames without broken surrogate pairs',async()=>{
    const ref='1'.repeat(32),body='a'.repeat(1799)+'🌍'+'\n'.repeat(2400);
    const app=desktopChatSession(async(path)=>Response.json(path.includes('/output?')?
      {chunks:[{seq:1,text:body}]}:{duplicate:false,task:{id:'fixture',state:'succeeded'}}),()=>true);
    expect(await app({type:'chat-submit',ref,text:'hello'})).toEqual({ok:true,receipt:'recorded'});
    let offset=0,value='';
    do{
      const response=await app({type:'chat-read',ref,after:0,offset}) as {chunk:{text:string;offset:number}};
      expect(response.chunk.text.isWellFormed()).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThan(16_384);
      value+=response.chunk.text;offset=response.chunk.offset;
    }while(offset);
    expect(value).toBe(body);
  });

  it('distinguishes a reserved reference from a durable receipt and never repeats a lost write',async()=>{
    const id='1'.repeat(32),taskId=randomUUID(),proposal={type:'chat-submit' as const,ref:id,text:'one'};
    const lookup={type:'chat-read' as const,ref:id,after:0,offset:0};
    let writes=0,key='',available=false;
    const call=async(path:string,body?:object)=>{
      if(body){
        writes++;key=(body as {messageId:string}).messageId;
        throw Error('response lost after submit');
      }
      if(path.includes('/submission-receipt')){
        expect(path.endsWith('messageId='+key)).toBe(true);
        return available?Response.json({taskId}):new Response(null,{status:404});
      }
      if(path.includes('/output?'))return Response.json({chunks:[]});
      expect(path.endsWith(taskId)).toBe(true);
      return Response.json({task:{id:taskId,state:'queued',approval:{id:'a',actionDigest:'digest',state:'pending'},promptReview:{text:'one',actionDigest:'digest'}}});
    };
    const session=desktopChatSession(call,()=>true,'Fixture Worker');
    expect(await session(proposal)).toEqual({ok:false,reason:'unconfirmed'});
    expect(await session(lookup)).toEqual({ok:false,reason:'unconfirmed'});
    expect(await session(proposal)).toEqual({ok:false,reason:'limit'});
    available=true;
    expect(await session(lookup)).toMatchObject({ok:true,receipt:'recorded',state:'queued',pending:true,executor:'Fixture Worker'});
    expect(writes).toBe(1);
  });

  it('creates only a pending task, scopes approval and visible result, and never replays',async()=>{
    const lab=await directoryLab();
    const peer=fileURLToPath(new URL('../helpers/runtime-proof/hold-peer.mjs',import.meta.url));
    const s=await lab.start({...lab.config,agent:{...lab.config.agent,args:[peer,lab.dir]}});
    try{
      // Bind only the in-process origin; no socket or real account is required.
      s.runtime.bindLoopback(origin);
      let active=true;
      const chat=s.runtime.desktopChat!(()=>active);
      const other=s.runtime.desktopChat!(()=>true);
      const ref='1'.repeat(32),approval={type:'chat-approve' as const,ref,review:'2'.repeat(32)};
      const review={type:'chat-read' as const,ref,after:0,offset:0};
      const text='整理本周要核对的里程碑。';
      const external=await (await s.call('',{messageId:randomUUID(),text:'unrelated task'})).json();
      expect(await chat({...review,ref:external.task.id.replaceAll('-','')})).toEqual({ok:false,reason:'unknown'});
      expect(await chat({type:'chat-submit',ref,text})).toEqual({ok:true,receipt:'recorded'});
      expect(await chat({type:'chat-submit',ref,text})).toEqual({ok:false,reason:'limit'});
      expect(await other(review)).toEqual({ok:false,reason:'unknown'});
      expect(await readFile(join(lab.dir,'wire'),'utf8').catch(()=>'' )).toBe('');
      const ready=await chat(review) as {ok:boolean;pending:boolean;review?:string};
      expect(ready).toMatchObject({ok:true,pending:true,review:expect.stringMatching(/^[a-f0-9]{32}$/)});
      expect(await chat(approval)).toEqual({ok:false,reason:'unconfirmed'});
      const exact:DesktopChatRequest={...approval,review:ready.review!};
      expect(await chat(exact)).toEqual({ok:true});
      expect(await chat(exact)).toEqual({ok:false,reason:'unconfirmed'});
      let cursor=0,transcript='';
      await vi.waitFor(async()=>{
        await s.runtime.pump();
        const view=await chat({...review,after:cursor}) as {state:string;chunk?:{seq:number;text:string}};
        if(view.chunk){cursor=view.chunk.seq;transcript+=view.chunk.text;}
        expect(view.state).toBe('succeeded');
        expect(transcript).toContain('本周有两项安排待确认');
      },{timeout:5000});
      expect((await s.get('/'+external.task.id)).task.approval.state).toBe('pending');
      const notes=(await readFile(join(lab.dir,'wire'),'utf8')).trim().split('\n').map(l=>JSON.parse(l).what);
      expect(notes.filter(x=>x.startsWith('prompt-'))).toEqual(['prompt-'+text]);
      active=false;
      expect(await chat(review)).toEqual({ok:false,reason:'unavailable'});
    }finally{await s.close();await lab.close();}
  });
});
