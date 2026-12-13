import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {expect,it,vi} from 'vitest';
import {codexBurstLab} from '../helpers/runtime-proof/codex-burst.ts';
import {acpLoginRequiredSummary} from '../../packages/protocol/src/execution.ts';

it.skipIf(!process.getuid)('keeps one Codex thread for two approved turns including a cold chat proposal and a retry notice',async()=>{
  const {lab,config,log}=await codexBurstLab(true);
  const s=await lab.start(config),fault=vi.fn(),loop={onDeferredFault:fault};
  const release=(n:number)=>writeFile(join(lab.dir,'release-'+n),'');
  try{
    const {task}=await (await s.call('',{text:'Synthetic burst 0',messageId:randomUUID()})).json();
    const path='/'+task.id;
    expect((await s.approve(task.id)).ok).toBe(true);
    const input={text:'Synthetic burst 1',requestId:randomUUID(),approvalId:task.approval.id};
    expect(await (await s.call(path+'/chat-input',input)).json()).toMatchObject({item:{state:'awaiting_run'}});
    await s.runtime.pump(loop);
    await vi.waitFor(async()=>expect((await s.get(path)).task.localPhase).toBe('retrying'),{timeout:5000});
    const {items:[item]}=await s.get(path+'/followups');
    expect(item.state).toBe('pending');
    expect((await s.call(path+'/followups/'+item.id+'/approval',{decision:'approve',digest:item.digest})).ok).toBe(true);
    await release(0);
    await vi.waitFor(async()=>expect(await readFile(log,'utf8')).toContain('inserted-1'),{timeout:5000});
    await release(1);
    await vi.waitFor(async()=>{
      await s.runtime.pump(loop);
      expect((await s.get(path)).task.state).toBe('succeeded');
    },{timeout:5000});
    const answer=await s.get(path+'/output?turns=1');
    expect(answer.chunks).toMatchObject([{text:'Answer 0',turns:[{id:item.id,after:1}]},{text:'Answer 1'}]);
    expect(JSON.stringify(answer)).not.toMatch(/private (warning|retry|reasoning)/);
    const methods=(await readFile(log,'utf8')).split('\n');
    expect(methods.filter(m=>m==='thread/start')).toHaveLength(1);
    expect(methods.filter(m=>m==='turn/start')).toHaveLength(2);
    expect(fault).not.toHaveBeenCalled();
  }finally{
    await Promise.all([release(0),release(1)]);
    await s.close();await lab.close();
  }
},20000);

it.skipIf(!process.getuid).each([false,true])('three Codex tasks survive notices before insertion and complete in reverse order (HTTPS %s)',async https=>{
  const {lab,config,log}=await codexBurstLab(https);
  const s=await lab.start(config),fault=vi.fn(),loop={onDeferredFault:fault};
  const release=(n:number)=>writeFile(join(lab.dir,'release-'+n),'');
  const ids:string[]=[];
  try{
    for(let n=0;n<3;n++){
      const {task}=await (await s.call('',{text:'Synthetic burst '+n,messageId:randomUUID()})).json();
      ids.push(task.id);
      expect((await s.approve(task.id)).status).toBe(200);
      await s.runtime.pump(loop);
    }
    const list=()=>Promise.all(ids.map(async id=>(await s.get('/'+id)).task));
    await vi.waitFor(async()=>{
      const active=await list();
      expect(active.map(t=>t.state)).toEqual(['running','running','running']);
      expect(active.map(t=>t.localPhase)).toEqual(['retrying','awaiting-output','awaiting-output']);
    },{timeout:9000});
    const active=await list();
    expect(JSON.stringify(active)).not.toMatch(/private (warning|retry|reasoning)/);
    expect(lab.db.prepare('SELECT count(*) n FROM runtime_context_usage').get()).toEqual({n:0});
    for(const n of [2,1,0]){
      await release(n);
      await vi.waitFor(async()=>{
        await s.runtime.pump(loop);
        expect((await s.get('/'+ids[n])).task.state).toBe('succeeded');
      },{timeout:3000});
      const reply=await s.get('/'+ids[n]+'/output');
      expect(reply.chunks.map((v:{text:string})=>v.text).join('')).toBe('Answer '+n);
    }
    const methods=(await readFile(log,'utf8')).split('\n');
    expect(methods.filter(m=>m==='turn/start')).toHaveLength(3);
    expect(methods.filter(m=>m.startsWith('inserted-')).sort()).toEqual(['inserted-0','inserted-1','inserted-2']);
    expect(fault).not.toHaveBeenCalled();
  }finally{
    await Promise.all([0,1,2].map(release));
    await s.close();await lab.close();
  }
},20000);

it.skipIf(!process.getuid)('does not claim a named provider is logged in or pass the prompt to a signed-out Codex',async()=>{
  const {lab,config,log}=await codexBurstLab(true,false);
  const s=await lab.start(config);
  try{
    expect(await (await s.call('/agent-readiness',{})).json()).toMatchObject({handshake:'confirmed',authentication:'unknown'});
    expect(await readFile(log,'utf8')).not.toContain('thread/start');
    const {task}=await (await s.call('',{text:'Synthetic burst 0',messageId:randomUUID()})).json();
    expect((await s.approve(task.id)).ok).toBe(true);
    await s.runtime.pump();
    expect((await s.get('/'+task.id)).task).toMatchObject({state:'failed',unsent:true,executionSummary:acpLoginRequiredSummary});
    const methods=await readFile(log,'utf8');
    expect(methods).toContain('account/read');
    expect(methods).not.toMatch(/thread\/start|turn\/start/);
  }finally{await s.close();await lab.close();}
},15000);

it.skipIf(!process.getuid)('a changed transport invalidates the previous launch approval before any adapter process starts',async()=>{
  const {lab,config,log,adapter,native}=await codexBurstLab(true);
  const previous=await lab.start({...config,agent:{...config.agent,codexLaunch:{adapter,native}}});
  try{
    const {task}=await (await previous.call('',{text:'Synthetic burst 0',messageId:randomUUID()})).json();
    expect((await previous.approve(task.id)).ok).toBe(true);
    await previous.close();
    const next=await lab.start(config);
    try{
      await next.runtime.pump();
      expect((await next.get('/'+task.id)).task).toMatchObject({registrationUnavailable:true});
      await expect(readFile(log)).rejects.toMatchObject({code:'ENOENT'});
    }finally{await next.close();}
  }finally{await previous.close();await lab.close();}
},10000);
