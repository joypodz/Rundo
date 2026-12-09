import {expect,it,vi} from 'vitest';
import {daemonCommand} from '../../apps/cli/src/daemon/command.ts';

it('runs only explicit local daemon operations, with distinct setup, status and shutdown',async()=>{
  const token='1'.repeat(64),directory='/fixture/.rundo',env={RUNDO_DAEMON_DIR:directory};
  const close=vi.fn(async()=>{});
  const ports={
    prepare:vi.fn(async()=>({created:true})),token:vi.fn(async()=>token),
    listen:vi.fn(async()=>({close})),probe:vi.fn(async()=>{}),stopped:vi.fn(async()=>{}),
  };
  expect(await daemonCommand(['init'],env,ports,'linux')).toEqual({ready:true,created:true});
  expect(ports.prepare).toHaveBeenCalledExactlyOnceWith(directory);
  expect(ports.listen).not.toHaveBeenCalled();
  expect(await daemonCommand(['status'],env,ports,'linux')).toEqual({ready:true,transport:'unix'});
  expect(ports.probe).toHaveBeenCalledExactlyOnceWith({directory,token});
  expect(await daemonCommand(['serve'],env,ports,'linux')).toEqual({stopped:true});
  expect(ports.listen).toHaveBeenCalledExactlyOnceWith({directory,token});
  expect(close).toHaveBeenCalledTimes(1);
  await expect(daemonCommand(['serve'],env,ports,'win32')).rejects.toThrow(/Named Pipe/);
  await expect(daemonCommand(['init'],{RUNDO_DAEMON_DIR:'/'},ports,'linux')).rejects.toThrow();
  expect(ports.listen).toHaveBeenCalledTimes(1);
  expect(ports.prepare).toHaveBeenCalledTimes(1);
});

it('selects the Windows transport for a canonical drive path and refuses unsupported relay mode',async()=>{
  const directory=String.raw`C:\Users\owner\.rundo-ipc`;
  const probe=vi.fn(async()=>{});
  const ports={
    prepare:vi.fn(async()=>({created:true})),token:vi.fn(async()=>'1'.repeat(64)),
    listen:vi.fn(async()=>({close:async()=>{}})),probe,stopped:vi.fn(async()=>{}),
  };
  const env={RUNDO_DAEMON_DIR:directory,RUNDO_EXPERIMENTAL_WINDOWS_IPC:'1'};
  await expect(daemonCommand(['status'],{RUNDO_DAEMON_DIR:directory},ports,'win32')).rejects.toThrow(/默认禁用/);
  expect(probe).not.toHaveBeenCalled();
  expect(await daemonCommand(['status'],env,ports,'win32')).toEqual({ready:true,transport:'windows-pipe'});
  expect(probe).toHaveBeenCalledWith({directory,token:'1'.repeat(64)});
  await expect(daemonCommand(['init'],{...env,RUNDO_DAEMON_DIR:directory+'\\..\\Other'},ports,'win32')).rejects.toThrow();
  await expect(daemonCommand(['serve'],{...env,RUNDO_DAEMON_RUNTIME_PORT:'8787'},ports,'win32')).rejects.toThrow(/尚未连接/);
  await expect(daemonCommand(['task-submit','c4a1db65-2db9-4b87-b3cb-01128576044d'],env,ports,'win32')).rejects.toThrow(/尚未连接/);
  expect(ports.prepare).not.toHaveBeenCalled();
  expect(ports.listen).not.toHaveBeenCalled();
  expect(ports.token).toHaveBeenCalledOnce();
});

it('closes its transport on unexpected broker exit instead of reporting a successful stop',async()=>{
  const close=vi.fn(async()=>{});
  const finished=Promise.reject(Error('unexpected broker exit'));
  void finished.catch(()=>{});
  const ports={
    prepare:vi.fn(),token:vi.fn(async()=>'a'.repeat(64)),probe:vi.fn(),
    listen:vi.fn(async()=>({close,done:finished})),
    stopped:vi.fn((signal?:AbortSignal)=>new Promise<void>(resolve=>signal?.addEventListener('abort',()=>resolve()))),
  };
  await expect(daemonCommand(['serve'],{RUNDO_DAEMON_DIR:'/fixture/.rundo'},ports,'linux')).rejects.toThrow('unexpected broker exit');
  expect(close).toHaveBeenCalledOnce();
  expect(ports.stopped.mock.calls[0][0]?.aborted).toBe(true);
});
