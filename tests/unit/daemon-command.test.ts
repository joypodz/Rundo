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
