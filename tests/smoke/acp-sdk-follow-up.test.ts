import {createHash} from 'node:crypto';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {runApprovedAcpFollowUp} from '../../packages/agent-drivers/src/node/acp-follow-up.ts';

const first={key:'fixture-first',text:'fixture start'};
const next={key:'fixture-next',text:'fixture followup'};
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');

it.each(['queue','steer','foreign'] as const)('SDK follows the original session and proof boundaries (%s)',async mode=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-followup-')));
  const peer=fileURLToPath(new URL('../helpers/acp-v2-follow-up-peer.mjs',import.meta.url));
  const agent={executable:await realpath(process.execPath),cwd:root,args:[peer,mode]};
  const grant={owner:'fixture-owner',workspace:'fixture',root},taskId='fixture-task';
  const out=vi.fn();
  try{
    const result=runApprovedAcpFollowUp(agent,grant,taskId,first,{...next,mode:mode==='queue'?'queue':'steer'},
      check=>check.owner===grant.owner&&check.workspace===grant.workspace&&check.taskId===taskId&&
        [first,next].some(prompt=>prompt.key===check.key&&digest(prompt.text)===check.digest),out,AbortSignal.timeout(1000));
    if(mode==='foreign'){
      await expect(result).rejects.toThrow();
      expect(out.mock.calls.flat().some(event=>event.promptKey===next.key)).toBe(false);
    }else{
      await expect(result).resolves.toEqual({foregroundEnded:true,followUpMode:mode});
      expect(out.mock.calls.flat().map(event=>event.promptKey)).toContain(next.key);
    }
  }finally{await rm(root,{recursive:true,force:true});}
});

it('rechecks the separate follow-up approval after the first turn starts',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-followup-revoked-')));
  const peer=fileURLToPath(new URL('../helpers/acp-v2-follow-up-peer.mjs',import.meta.url));
  const agent={executable:await realpath(process.execPath),cwd:root,args:[peer,'queue']};
  let canFollow=true;
  const grants=vi.fn(check=>check.key===first.key
    ? check.digest===digest(first.text)
    : check.key===next.key&&check.digest===digest(next.text)&&canFollow);
  const out=vi.fn((_event:{promptKey:string})=>{canFollow=false;});
  try{
    await expect(runApprovedAcpFollowUp(agent,{owner:'fixture-owner',workspace:'fixture',root},
      'fixture-task',first,{...next,mode:'queue'},grants,out,AbortSignal.timeout(1000))).rejects.toThrow();
    expect(out).toHaveBeenCalledTimes(1);
    expect(out.mock.calls[0][0]).toMatchObject({promptKey:first.key});
  }finally{await rm(root,{recursive:true,force:true});}
});
