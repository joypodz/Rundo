import {expect,it,vi} from 'vitest';
import {parseRelayConfig,scopedDeviceAction,scopedDeviceObservation} from '../../apps/cli/src/daemon/device-relay-command.ts';
import type {TunnelCommand} from '../../apps/cli/src/daemon/sse-post-client.ts';

const listed='418c54d2-46ca-4c40-987f-dc723993398a';
const localId='a45eeee5-084c-4c1a-8f03-eae50bbcc013';
const otherId='1d813789-2f59-420f-bf65-d75a9abcf041';
const config={origin:'https://control.example.test',nodeId:'my-node',leaseId:'test-lease',token:'aa'.repeat(32),
  lastCommand:0,lastEvent:0,port:8765,bindings:[{remoteTaskId:listed,localTaskId:localId,allowCancel:true}]};
const stop=new AbortController().signal;
const base={v:1,seq:1,kind:'TASK_DISPATCH',taskId:listed,nodeId:config.nodeId,leaseId:config.leaseId} as const;

it('accepts an exact approved binding on the local runtime, not raw remote task instructions',async()=>{
  const parsed=parseRelayConfig(config);
  const local=vi.fn()
    .mockResolvedValueOnce({id:localId,state:'queued',cancellationRequested:false})
    .mockResolvedValueOnce({id:localId,state:'running',cancellationRequested:false})
    .mockResolvedValueOnce({id:localId,state:'cancel_requested',cancellationRequested:true});
  const action=scopedDeviceAction(parsed,local);
  expect(await action({...base,taskId:otherId},stop)).toBe('refused');
  expect(await action({...base,leaseId:'unknown'},stop)).toBe('refused');
  expect(await action({...base,kind:'TASK_STEER'},stop)).toBe('refused');
  expect(local).not.toHaveBeenCalled();
  expect(await action(base,stop)).toBe('refused');
  expect(await action(base,stop)).toBe('accepted');
  expect(await action({...base,kind:'TASK_CANCEL'},stop)).toBe('accepted');
  expect(local.mock.calls).toEqual([[localId],[localId],[localId,'cancel']]);
});

it('requires an explicit cancel grant and freezes on an unconfirmed local mutation',async()=>{
  const task:Readonly<TunnelCommand>={...base,kind:'TASK_CANCEL'};
  const local=vi.fn(async()=>undefined);
  const denied=scopedDeviceAction(parseRelayConfig({...config,bindings:[{...config.bindings[0],allowCancel:false}]}),local);
  expect(await denied(task,stop)).toBe('refused');
  expect(local).not.toHaveBeenCalled();
  const granted=scopedDeviceAction(parseRelayConfig(config),local);
  await expect(granted(task,stop)).rejects.toThrow();
  expect(local).toHaveBeenCalledExactlyOnceWith(localId,'cancel');
  expect(()=>parseRelayConfig({...config,origin:'http://control.example.test'})).toThrow();
  expect(()=>parseRelayConfig({...config,bindings:[...config.bindings,...config.bindings]})).toThrow();
});

it('dispatches only a local approval explicitly pinned in private binding configuration',async()=>{
  const grant={approvalId:'a4155139-d8bf-4af3-b557-d3bc65de05c8',actionDigest:'c4'.repeat(32)};
  const local=vi.fn(),launch=vi.fn().mockResolvedValueOnce('accepted').mockResolvedValueOnce('refused').mockResolvedValueOnce(undefined);
  const bound={...config,bindings:[{...config.bindings[0],dispatch:grant}]};
  const action=scopedDeviceAction(parseRelayConfig(bound),local,launch);
  expect(await action({...base,taskId:otherId},stop)).toBe('refused');
  expect(await action({...base,kind:'TASK_STEER'},stop)).toBe('refused');
  expect(await action(base,AbortSignal.abort())).toBe('refused');
  expect(launch).not.toHaveBeenCalled();
  expect(await action(base,stop)).toBe('accepted');
  expect(await action(base,stop)).toBe('refused');
  await expect(action(base,stop)).rejects.toThrow();
  expect(launch.mock.calls).toEqual(Array(3).fill([localId,grant]));
  expect(local).not.toHaveBeenCalled();
  expect(()=>parseRelayConfig({...config,bindings:[{...bound.bindings[0],dispatch:{...grant,prompt:'remote override'}}]})).toThrow();
});

it('requires a separate read-only mapping and cannot use it to dispatch or cancel',async()=>{
  const mapping={...config.bindings[0],allowCancel:false,readOnlyStatus:true};
  const parsed=parseRelayConfig({...config,bindings:[mapping]});
  const local=vi.fn(async()=>({id:localId,state:'succeeded' as const,cancellationRequested:false}));
  const launch=vi.fn();
  const read=scopedDeviceObservation(parsed,local),act=scopedDeviceAction(parsed,local,launch);
  const command={...base,kind:'TASK_OBSERVE'} as const;
  expect(read({...command,taskId:otherId})).toBeUndefined();
  expect(read({...command,leaseId:'old'})).toBeUndefined();
  expect(read(base)).toBeUndefined();
  expect(scopedDeviceObservation(parseRelayConfig(config),local)(command)).toBeUndefined();
  expect(await act(base,stop)).toBe('refused');
  expect(await act({...base,kind:'TASK_CANCEL'},stop)).toBe('refused');
  expect(await act(command,stop)).toBe('refused');
  expect(local).not.toHaveBeenCalled();
  expect(launch).not.toHaveBeenCalled();
  expect(await read(command)?.()).toBe('succeeded');
  expect(local).toHaveBeenCalledExactlyOnceWith(localId);
  expect(()=>parseRelayConfig({...config,bindings:[{...mapping,allowCancel:true}]})).toThrow();
  expect(()=>parseRelayConfig({...config,bindings:[{...mapping,observe:true}]})).toThrow();
});
