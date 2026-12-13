import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {writeFile,readFile} from 'node:fs/promises';
import {expect,it,vi} from 'vitest';
import {directoryLab,origin} from '../helpers/runtime-proof/directory.ts';

async function fixture(maximum=3){
  const lab=await directoryLab();
  const peer=fileURLToPath(new URL('../helpers/runtime-proof/hold-peer.mjs',import.meta.url));
  const config={...lab.config,additionalAgents:undefined,agent:{...lab.config.agent,args:[peer,lab.dir],maxFollowupTurns:maximum}};
  let now=Date.now();
  const s=await lab.start(config,()=>now);
  s.runtime.bindLoopback(origin);
  const {task}=await (await s.call('',{messageId:randomUUID(),text:'整理发票导出'})).json();
  const path='/'+task.id,offer=path+'/chat-input',inputs=path+'/followups';
  const proposal=(text='发票导出再增加日期')=>({requestId:randomUUID(),approvalId:task.approval.id,text});
  const send=async(body=proposal())=>{
    const response=await s.call(offer,body);
    expect(response.status).toBe(201);
    const result=await response.json();expect(result.taskId).toBe(task.id);
    return result.item;
  };
  const decide=(item:{id:string;digest:string},decision='approve')=>
    s.call(inputs+'/'+item.id+'/approval',{digest:item.digest,decision});
  const wire=async()=> (await readFile(join(lab.dir,'wire'),'utf8')).split('\n').filter(Boolean)
    .map(line=>JSON.parse(line).what as string);
  return {lab,s,config,path,offer,inputs,task,proposal,send,decide,wire,
    release:(key:string)=>writeFile(join(lab.dir,'release-'+key),'ok'),
    advance:(ms:number)=>{now+=ms;},async close(){await s.close();await lab.close();}};
}

it('keeps a cold-start receipt inert, binds to this launch only, and delivers ordered supplements through one writer',async()=>{
  const kit=await fixture(),{lab,s,offer,inputs,task,proposal,send,decide,wire,release}=kit;
  try{
    expect(await s.get('')).toMatchObject({chatRouting:1,chatTail:1});
    const body=proposal();
    expect((await s.call(offer,body)).status).toBe(409);
    expect((await s.approve(task.id)).ok).toBe(true);
    const first=await send(body);
    expect(first).toMatchObject({mode:'queue',state:'awaiting_run',text:body.text});
    expect((await decide(first)).status).toBe(409);
    expect(await (await s.call(offer,body)).json()).toMatchObject({duplicate:true,item:first});
    expect((await s.call(offer,{...body,text:'replaced'})).status).toBe(409);
    expect((await s.get(inputs+'?requestId='+body.requestId)).receipt).toBe(first.id);
    expect(lab.db.prepare('SELECT COUNT(*) AS n FROM runtime_tasks').get()).toEqual({n:1});
    await s.runtime.pump();
    const bound=(await s.get(inputs)).items[0];
    expect(bound).toMatchObject({state:'pending',id:first.id});
    expect(bound.digest).not.toBe(first.digest);
    expect((await decide(first)).status).toBe(409);
    expect(await (await s.call(offer,body)).json()).toMatchObject({duplicate:true,item:bound});
    expect((await wire()).filter(x=>x.startsWith('prompt-'))).toEqual(['prompt-整理发票导出']);
    expect((await decide(bound)).ok).toBe(true);
    const second=await send(proposal('发票导出也按月份汇总'));
    expect((await decide(second)).ok).toBe(true);
    await release('invoice');
    await vi.waitFor(async()=>expect((await s.get(inputs+'?turns=1')).turns).toEqual([{id:first.id,after:1}]),{timeout:3000});
    await release('invoice-2');
    await vi.waitFor(async()=>expect((await s.get(inputs+'?turns=1')).turns).toEqual([{id:first.id,after:1},{id:second.id,after:2}]),{timeout:3000});
    await release('invoice-3');
    await vi.waitFor(async()=>{
      await s.runtime.pump();
      expect((await s.get(kit.path)).task.state).toBe('succeeded');
    },{timeout:3000});
    const messages=await wire(),runs=messages.filter(x=>x.startsWith('routed-')).map(x=>x.split('fake-')[1]);
    expect(runs).toHaveLength(3);expect(new Set(runs).size).toBe(1);
    expect(messages.filter(x=>x.startsWith('prompt-'))).toEqual(['prompt-整理发票导出','prompt-'+body.text,'prompt-'+second.text]);
    expect((await s.call(offer,proposal())).status).toBe(409);
    const cursor=kit.path+'/output?after=2';
    expect((await s.get(cursor)).chunks[0]).not.toHaveProperty('turns');
    const boundaries=[{id:first.id,after:1},{id:second.id,after:2}];
    expect((await s.get(cursor+'&turns=1')).chunks[0]).toMatchObject({seq:3,turns:boundaries});
    expect((await s.get('/chat-tail?watch='+task.id+'.2&turns=1')).items[0].chunks[0]).toMatchObject({seq:3,turns:boundaries});
    const stream=await s.call(kit.path+'/output-stream?after=2&turns=1');
    expect(await stream.text()).toContain(JSON.stringify(boundaries));
    const receipt=await s.get(inputs+'?requestId='+body.requestId);
    expect(receipt).toMatchObject({receipt:first.id,items:[{state:'inserted'},{state:'inserted'}]});
    expect(JSON.stringify(receipt)).not.toMatch(/requestId|insertedId|runId|externalId/);
  }finally{await kit.close();}
});

it('scopes suggestions to the local Web owner, original approval, direct task and exact registration',async()=>{
  const kit=await fixture(),{lab,s,offer,inputs,task,proposal}=kit;
  try{
    await s.approve(task.id);
    const body=proposal();
    for(const [extra,status] of [[{origin:''},403],[{origin:'https://example.invalid'},403],
      [{'sec-fetch-site':'cross-site'},403],[{authorization:''},401]] as const)
      expect((await s.call(offer,body,extra)).status).toBe(status);
    for(const bad of [{...body,text:''},{...body,text:'好'.repeat(1001)},{...body,mode:'steer'},
      {...body,runId:'guessed'},{...body,workspace:'lab'},{...body,requestId:'invalid'}])
      expect((await s.call(offer,bad)).status).toBe(400);
    expect((await s.call(offer,{...body,approvalId:randomUUID()})).status).toBe(409);
    for(const [table,column,value] of [['runtime_tasks','thread','other'],['runtime_tasks','actor','other'],
      ['runtime_tasks','tenant','other'],['runtime_tasks','installation','other'],['runtime_tasks','channel','feishu'],
      ['runtime_session_nodes','workspace','other'],['runtime_session_nodes','mode','orchestrate']] as const){
      lab.db.exec('SAVEPOINT scope_check');
      try{
        lab.db.prepare('UPDATE '+table+' SET '+column+'=? WHERE '+(table==='runtime_tasks'?'id':'task_id')+'=?').run(value,task.id);
        expect([404,409]).toContain((await s.call(offer,body)).status);
      }finally{lab.db.exec('ROLLBACK TO scope_check; RELEASE scope_check');}
    }
    expect((await s.get(inputs)).items).toEqual([]);
    await s.runtime.pump();
    await s.close();
    const next=await lab.start(kit.config);
    try{
      expect((await next.call(offer,body)).status).toBe(409);
      expect((await next.get(inputs)).items).toEqual([]);
    }finally{await next.close();}
  }finally{await s.close();await lab.close();}
});

it('a long answer cannot consume an expired grant or prevent a later exact approval from reaching its original session',async()=>{
  const kit=await fixture(),{s,inputs,task,send,decide,proposal,release,wire,advance}=kit;
  try{
    await s.approve(task.id);await s.runtime.pump();
    const old=await send();
    expect((await decide(old)).ok).toBe(true);
    // Let at least one mid-turn poll run while the first approval is valid.
    await new Promise(resolve=>setTimeout(resolve,260));
    expect((await s.get(inputs)).items[0].state).toBe('approved');
    advance(98_000);
    const fresh=await send(proposal('发票导出再增加日期范围'));
    expect((await decide(fresh)).ok).toBe(true);
    await release('invoice');
    await vi.waitFor(async()=>expect((await s.get(inputs)).items).toMatchObject([
      {id:old.id,state:'expired'},{id:fresh.id,state:'inserted'},
    ]),{timeout:3000});
    expect((await wire()).filter(x=>x.startsWith('prompt-'))).toEqual(['prompt-整理发票导出','prompt-'+fresh.text]);
    await release('invoice-2');
  }finally{await kit.close();}
});

it.each(['cancel','expire','changed','limit'])('does not carry a proposed message across %s',async reason=>{
  const kit=await fixture(reason==='limit'?0:2),{lab,s,path,inputs,task,send,decide,advance}=kit;
  try{
    await s.approve(task.id);
    const item=await send();
    if(reason==='cancel')await s.call(path+'/cancel',{});
    if(reason==='expire')advance(60_001);
    if(reason==='changed')lab.db.prepare("UPDATE runtime_followups SET text='different' WHERE id=?").run(item.id);
    if(reason==='changed'||reason==='limit')await s.runtime.pump();
    const data=await s.get(inputs);
    expect(data.items).toMatchObject([{state:reason==='expire'?'expired':reason==='limit'?'limit_reached':'not_sent'}]);
    expect((await decide(data.items[0])).status).toBe(409);
  }finally{await kit.close();}
});
