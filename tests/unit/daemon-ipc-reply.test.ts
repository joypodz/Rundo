import {expect,it,vi} from 'vitest';
import {readDaemonResponse,replyToDaemonFrame,requestFrame} from '../../apps/cli/src/daemon/ipc-frame.ts';

const id='c4a1db65-2db9-4b87-b3cb-01128576044d';
const token='f'.repeat(64);
const expected=Buffer.from(token);
const wire=(line:string)=>Buffer.from(line);

it.each(['unix','windows-pipe'] as const)('keeps %s health transport and owner authentication separate',async transport=>{
  const taskStatus=vi.fn(async()=>({id,state:'queued' as const,cancellationRequested:false}));
  const binding={directory:'unused',token,taskStatus};
  const reply=await replyToDaemonFrame(wire(requestFrame(binding)),expected,binding,transport);
  expect(readDaemonResponse(wire(reply),transport)).toBeUndefined();
  const other=transport==='unix'?'windows-pipe':'unix';
  expect(()=>readDaemonResponse(wire(reply),other)).toThrow();
  const bad=[wire(requestFrame({...binding,token:'0'.repeat(64)},id)),wire(requestFrame(binding,id)+'\n'),
    Buffer.from([0xc1,0x8a,10]),wire(JSON.stringify({op:'task-status',id,token,path:'/outside'})+'\n')];
  for(const frame of bad)expect(await replyToDaemonFrame(frame,expected,binding,transport)).toBe('{"ok":false}\n');
  expect(taskStatus).not.toHaveBeenCalled();
  const result=await replyToDaemonFrame(wire(requestFrame(binding,id,'submit','明确提交')),expected,binding,transport);
  expect(readDaemonResponse(wire(result),transport,id,'submit')).toEqual({id,state:'queued',cancellationRequested:false});
  expect(taskStatus).toHaveBeenCalledExactlyOnceWith(id,'submit','明确提交');
});
