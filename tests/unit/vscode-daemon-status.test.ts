import {EventEmitter} from 'node:events';
import {createRequire} from 'node:module';
import {expect,it,vi} from 'vitest';
import {replyToDaemonFrame} from '../../apps/cli/src/daemon/ipc-frame.ts';

const {daemonTaskStatus}=createRequire(import.meta.url)('../../apps/vscode-extension/src/daemon-status.cjs');
const id='c4a1db65-2db9-4b87-b3cb-01128576044d',token='f'.repeat(64),dir='/tmp/rundo-private';
const mode=(uid=123)=>({uid,mode:0o700});
const binding={directory:dir,token,taskStatus:vi.fn(async()=>({id,state:'running' as const,cancellationRequested:true}))};

function harness(reply?:(line:string)=>Promise<string>){
  const client=new EventEmitter();
  const end=vi.fn(async(line:string)=>{
    const value=await (reply?.(line)??replyToDaemonFrame(Buffer.from(line),Buffer.from(token),binding,'unix'));
    client.emit('data',Buffer.from(value));client.emit('end');client.emit('close');
  });
  const destroy=vi.fn(error=>{client.emit('error',error);client.emit('close');});
  const tokenFile={
    stat:vi.fn(async()=>({...mode(),size:65,isFile:()=>true})),
    read:vi.fn(async (dst:Buffer,offset:number,len:number)=>({bytesRead:Buffer.from(token+'\n').copy(dst,offset,offset,offset+len)})),
    close:vi.fn(async()=>{}),
  };
  const io={
    homedir:()=>'/tmp',
    getuid:()=>123,
    realpath:vi.fn(async(path:string)=>path),
    lstat:vi.fn(async(path:string)=>path===dir+'/daemon.sock'?{...mode(),isDirectory:()=>false,isSocket:()=>true}:
      {...(path==='/tmp'?{uid:0,mode:0o1777}:mode()),isDirectory:()=>true,isSocket:()=>false}),
    open:vi.fn(async()=>tokenFile),
    createConnection:vi.fn(()=>{queueMicrotask(()=>client.emit('connect'));return Object.assign(client,{end,destroy});}),
  };
  return {end,destroy,io,tokenFile};
}

it('reads a bounded authenticated task status using the production Daemon frame handler',async()=>{
  const {end,io,tokenFile}=harness();
  expect(await daemonTaskStatus(id,{RUNDO_HOME:dir},io)).toEqual({state:'running',cancellationRequested:true});
  expect(io.createConnection).toHaveBeenCalledExactlyOnceWith(dir+'/daemon.sock');
  expect(JSON.parse(end.mock.calls[0]?.[0]??'')).toEqual({op:'task-status',id,token});
  expect(binding.taskStatus).toHaveBeenCalledExactlyOnceWith(id,'status',undefined);
  expect(tokenFile.close).toHaveBeenCalledOnce();
});

it('fails closed for ambiguous config, replaced directories and foreign sockets before reading the token',async()=>{
  const {io}=harness();
  await expect(daemonTaskStatus(id,{RUNDO_HOME:dir,RUNDO_DAEMON_DIR:'/different'},io)).rejects.toThrow(/unavailable/);
  io.realpath.mockResolvedValueOnce('/different');
  await expect(daemonTaskStatus(id,{RUNDO_HOME:dir},io)).rejects.toThrow(/unavailable/);
  const isDirectory=()=>true,isSocket=()=>false;
  io.lstat.mockResolvedValueOnce({...mode(),isDirectory,isSocket});
  io.lstat.mockResolvedValueOnce({uid:0,mode:0o777,isDirectory,isSocket});
  await expect(daemonTaskStatus(id,{RUNDO_HOME:dir},io)).rejects.toThrow(/unavailable/);
  io.lstat.mockResolvedValueOnce({...mode(),isDirectory,isSocket});
  io.lstat.mockResolvedValueOnce({uid:0,mode:0o1777,isDirectory,isSocket});
  io.lstat.mockResolvedValueOnce({uid:0,mode:0o755,isDirectory,isSocket});
  io.lstat.mockResolvedValueOnce({...mode(456),isDirectory:()=>false,isSocket:()=>true});
  await expect(daemonTaskStatus(id,{RUNDO_HOME:dir},io)).rejects.toThrow(/unavailable/);
  expect(io.open).not.toHaveBeenCalled();
  expect(io.createConnection).not.toHaveBeenCalled();
});

it.each([
  ()=>'a'.repeat(1025),
  ()=>JSON.stringify({ok:true,task:{id:'unrelated',state:'running',cancellationRequested:false}})+'\n',
  ()=>JSON.stringify({ok:true,task:{id,state:'running',cancellationRequested:false}})+'\n\n',
])('rejects malformed, overlong and foreign-task responses',async reply=>{
  const {io}=harness(async()=>reply());
  await expect(daemonTaskStatus(id,{RUNDO_HOME:dir},io)).rejects.toThrow(/unavailable/);
});
