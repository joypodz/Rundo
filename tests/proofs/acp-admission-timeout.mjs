// Independent wall-clock proof of the real production deadline. No clock mocks,
// live Agent, credentials, external requests or access to a user's workspace.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {directoryLab} from '../helpers/runtime-proof/directory.ts';
import {acpAdmissionMs} from '../../packages/agent-drivers/src/node/acp-stdio.ts';
import {acpRefusalSummary} from '../../packages/protocol/src/execution.ts';

const peer=fileURLToPath(new URL('../helpers/acp-authenticated-session-peer.mjs',import.meta.url));
const cases=[['handshake-stall','connection'],['status-stall','authentication'],['new-stall','session'],['prompt-stall','sending']];
async function exercise([scenario,phase]){
  const lab=await directoryLab(),log=join(lab.dir,'methods');
  const s=await lab.start({...lab.config,additionalAgents:undefined,agent:{...lab.config.agent,args:[peer,scenario,log]}});
  const sent=phase==='sending';
  let pump;
  try{
    const {task}=await (await s.call('',{messageId:randomUUID(),text:'fixture'})).json();
    assert.ok((await s.approve(task.id)).ok);
    const view=async()=>(await s.get('/'+task.id)).task;
    const start=Date.now();
    pump=s.runtime.pump();
    for(;;){
      const live=await view();
      if(live.localPhase===phase)break;
      assert.ok(Date.now()-start<8000,'missing preparation phase '+phase);
      await pause(30);
    }
    const slow=await view();
    assert.equal(slow.state,'submitting');
    assert.equal(slow.unsent,undefined);
    await pump;
    const ms=Date.now()-start;
    assert.ok(ms>=acpAdmissionMs-1000&&ms<=acpAdmissionMs+6000,'unexpected deadline '+ms);
    const result=await view();
    assert.equal(result.state,sent?'submitting':'failed');
    assert.equal(result.unsent,sent?undefined:true);
    assert.equal(result.localPhase,sent?'unconfirmed':undefined);
    assert.equal(result.executionSummary,sent?undefined:acpRefusalSummary(phase));
    await s.runtime.pump();
    const lines=(await readFile(log,'utf8')).split('\n');
    const count=method=>lines.filter(value=>value===method).length;
    assert.equal(count('initialize'),1);assert.equal(count('session/prompt'),Number(sent));
    assert.equal(lab.db.prepare('SELECT spent FROM runtime_local_prompts').get().spent,Number(sent));
    return {phase,ms,after:result.localPhase??result.state,prompts:count('session/prompt')};
  }finally{await s.close();await pump;await lab.close();}
}
const timeout=setTimeout(()=>{console.error('ACP preparation failed to return within its deadline');process.exit(2);},acpAdmissionMs+11000);
try{console.log(JSON.stringify({admissionMs:acpAdmissionMs,results:await Promise.all(cases.map(exercise))}));}
finally{clearTimeout(timeout);}
