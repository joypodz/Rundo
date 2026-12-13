import {it,expect,vi} from 'vitest';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {appendFile,copyFile,readFile,writeFile} from 'node:fs/promises';
import {directoryLab,origin,routes} from '../helpers/runtime-proof/directory.ts';
import {acpUnsentSummary} from '../../packages/protocol/src/execution.ts';

it.each(['replace','pause','cancel','expire'])('stops an admitted Node adapter at session/new after %s and records zero prompts',async cause=>{
  const lab=await directoryLab(),peer=lab.alternate;
  await copyFile(fileURLToPath(new URL('../helpers/runtime-proof/hold-peer.mjs',import.meta.url)),peer);
  const config={...lab.config,additionalAgents:undefined,agent:{...lab.config.agent,args:[peer,lab.dir]}};
  const file=(s:string)=>join(lab.dir,s);
  let now=Date.now();
  const s=await lab.start(config,()=>now);
  const wire=()=>readFile(file('wire'),'utf8').catch(()=>'');
  let pumping:Promise<number>|undefined;
  try{
    await writeFile(file('hold'),'hold');
    const {task}=await (await s.call('',{messageId:randomUUID(),text:'not delivered'})).json();
    expect((await s.approve(task.id)).status).toBe(200);
    pumping=s.runtime.pump();
    await vi.waitFor(async()=>expect(await wire()).toContain('"barrier"'),{timeout:4500});
    if(cause==='replace')await appendFile(peer,'\n// replacement\n');
    if(cause==='cancel')expect((await s.call('/'+task.id+'/cancel',{})).status).toBe(200);
    if(cause==='pause')expect((await s.runtime.app.request(origin+routes+'/operator-controls',{headers:s.headers,method:'PUT',
      body:JSON.stringify({revision:0,pauseStarts:true,pausedChannels:[]})})).status).toBe(200);
    if(cause==='expire')now+=900_000;
    await writeFile(file('release'),'done');
    await pumping;
    await s.runtime.pump();
    const result=await s.get('/'+task.id);
    expect(result.task.state).toBe(cause==='cancel'?'cancelled':'failed');
    if(cause!=='cancel')expect(result.task.executionSummary).toBe(acpUnsentSummary);
    expect(lab.db.prepare('SELECT spent FROM runtime_local_prompts').get()).toEqual({spent:0});
    expect(await wire()).not.toContain('prompt-');
  }finally{
    await writeFile(file('release'),'done');
    await pumping?.catch(()=>{});
    await s.close();await lab.close();
  }
},10000);

it('the active loop reserves eight live slots at most and admits the ninth after capacity returns',async()=>{
  const lab=await directoryLab();
  const peer=fileURLToPath(new URL('../helpers/runtime-proof/hold-peer.mjs',import.meta.url));
  const config={...lab.config,additionalAgents:undefined,agent:{...lab.config.agent,args:[peer,lab.dir]}};
  const file=(s:string)=>join(lab.dir,s);
  const s=await lab.start(config);
  const wire=()=>readFile(file('wire'),'utf8').catch(()=>'');
  const failures=vi.fn(),loop={onDeferredFault:failures};
  const count=(state:string)=>Number(lab.db.prepare('SELECT count(*) AS n FROM runtime_tasks WHERE state=?').get(state)?.n);
  try{
    await writeFile(file('hold'),'hold');
    for(let i=0;i<9;i++){
      const {task}=await (await s.call('',{messageId:randomUUID(),text:'B'})).json();
      expect((await s.approve(task.id)).status).toBe(200);
    }
    await s.runtime.pump(loop);
    await vi.waitFor(async()=>expect((await wire()).match(/"barrier"/g)).toHaveLength(8),{timeout:4500});
    await s.runtime.pump(loop);
    expect(count('submitting')).toBe(8);
    expect(count('queued')).toBe(1);
    expect(await wire()).not.toContain('prompt-');
    await writeFile(file('release'),'done');
    await vi.waitFor(async()=>{
      await s.runtime.pump(loop);
      expect(count('succeeded')).toBe(9);
    },{timeout:6500});
    expect((await wire()).match(/prompt-B/g)).toHaveLength(9);
    expect(failures).not.toHaveBeenCalled();
  }finally{
    await writeFile(file('release'),'done');
    await s.close();await lab.close();
  }
},15000);
