import {expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import {directoryLab} from '../helpers/runtime-proof/directory.ts';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';
import {acpSessionToolsUnavailable} from '../../packages/protocol/src/execution.ts';

it.each(['no-listener','ignored','initialize','ready','listed','direct'])(
  'physically enrolled peer at stage %s must discover mandatory tools before a prompt',async phase=>{
    const lab=await directoryLab(),wire=join(lab.dir,'phases');
    const peer=fileURLToPath(new URL('../helpers/runtime-proof/session-admission-peer.mjs',import.meta.url));
    const s=await lab.start({...lab.config,additionalAgents:undefined,orchestration:true,
      agent:{...lab.config.agent,args:[peer,wire,phase]}});
    let listener:Awaited<ReturnType<typeof listenRuntimeLoopback>>|undefined;
    try{
      if(phase!=='no-listener')listener=await listenRuntimeLoopback({...s.runtime,pump:async()=>0});
      const {task}=await (await s.call('',{messageId:randomUUID(),text:'synthetic',
        mode:phase==='direct'?'direct':'orchestrate'})).json();
      expect((await s.approve(task.id)).status).toBe(200);
      const allowed=phase==='listed'||phase==='direct';
      await vi.waitFor(async()=>{
        await s.runtime.pump();
        const detail=(await s.get('/'+task.id)).task;
        expect(detail.state).toBe(allowed?'succeeded':'failed');
        if(!allowed)expect(detail.executionSummary).toBe(acpSessionToolsUnavailable);
      },{timeout:5000});
      const phases=await readFile(wire,'utf8').catch(()=>'');
      expect(phases).toBe(phase==='no-listener'?'':'opened\nnew\n'+(allowed?'prompt\n':''));
      expect(lab.db.prepare('SELECT spent FROM runtime_local_prompts').get()).toEqual({spent:Number(allowed)});
      expect(lab.db.prepare('SELECT count(*) AS n FROM runtime_tasks').get()).toEqual({n:1});
    }finally{await listener?.close();await s.close();await lab.close();}
  },10_000);
