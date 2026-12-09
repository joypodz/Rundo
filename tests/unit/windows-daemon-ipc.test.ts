import {expect,it,vi} from 'vitest';
import {windowsDaemonDirectory,windowsDaemonIpc} from '../../apps/cli/src/daemon/windows-ipc.ts';

const directory=String.raw`C:\Users\owner\.rundo-ipc`;
const token='1'.repeat(64);
const id='c4a1db65-2db9-4b87-b3cb-01128576044d';
const frame=(value:unknown)=>Buffer.from(JSON.stringify(value)+'\n').toString('base64');
const decode=(value:string)=>JSON.parse(Buffer.from(value,'base64').toString('utf8'));

it.each([
  String.raw`\\remote\share\rundo`,String.raw`\\?\C:\Users\owner`,String.raw`C:relative`,
  "C:\\",String.raw`C:\Users\owner\..\foreign`,String.raw`C:\Users\owner\stream:file`,
  String.raw`C:\Users\NUL.txt`,String.raw`C:\Users\trailing.`,String.raw`C:/Users/owner`,
])('rejects non-local or ambiguous Windows path %s',path=>{
  expect(()=>windowsDaemonDirectory(path)).toThrow();
});

it('keeps verification and payload exchange behind the injected Windows broker',async()=>{
  const send=vi.fn(),close=vi.fn(async()=>{});
  const open=vi.fn(()=>({send,close,closed:Promise.resolve(0),
    next:vi.fn().mockResolvedValueOnce(frame({ok:true,transport:'windows-pipe'}))}));
  await windowsDaemonIpc(open).probe({directory,token});
  expect(open).toHaveBeenCalledExactlyOnceWith('exchange',directory);
  expect(decode(send.mock.calls[0][0])).toEqual({op:'ping',token});
  expect(close).toHaveBeenCalledOnce();
  open.mockImplementationOnce(()=>({send,close,closed:Promise.resolve(1),
    next:vi.fn().mockResolvedValueOnce(frame({ok:true,transport:'windows-pipe'}))}));
  await expect(windowsDaemonIpc(open).probe({directory,token})).rejects.toThrow();
});

it('never invokes the task bridge for invalid tokens, and supports submit, cancel and status',async()=>{
  const send=vi.fn(),close=vi.fn(async()=>{});
  const next=vi.fn().mockResolvedValueOnce('ready')
    .mockResolvedValueOnce(frame({op:'task-status',token:'2'.repeat(64),id}))
    .mockResolvedValueOnce(frame({op:'task-submit',token,id,text:'任务'}))
    .mockResolvedValueOnce(frame({op:'task-cancel',token,id}))
    .mockResolvedValueOnce(frame({op:'task-status',token,id}))
    .mockRejectedValueOnce(Error('broker closed'));
  const taskStatus=vi.fn().mockResolvedValue({id,state:'queued',cancellationRequested:false});
  const server=await windowsDaemonIpc(()=>({send,next,close,closed:Promise.resolve(1)})).listen({directory,token,taskStatus});
  await expect(server.done).rejects.toThrow('broker closed');
  expect(taskStatus.mock.calls).toEqual([[id,'submit','任务'],[id,'cancel',undefined],[id,'status',undefined]]);
  expect(decode(send.mock.calls[0][0])).toEqual({ok:false});
  expect(decode(send.mock.calls[3][0])).toEqual({ok:true,task:{id,state:'queued',cancellationRequested:false}});
  expect(close).toHaveBeenCalledOnce();
});
