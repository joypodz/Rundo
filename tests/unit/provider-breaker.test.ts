import {afterEach,expect,it,vi} from 'vitest';
import {createProviderBreaker} from '../../packages/core/src/index.ts';

afterEach(()=>vi.useRealTimers());

it.each([429,'timeout'] as const)('parks new admission for 60 seconds after %s and restores lazily',failure=>{
  vi.useFakeTimers();vi.setSystemTime(1000);
  const gate=createProviderBreaker();
  expect(gate.availability()).toEqual({state:'ready'});
  gate.observeFailure(failure);
  vi.advanceTimersByTime(59_999);
  expect(gate.availability()).toEqual({state:'cooldown',retryAt:61_000});
  vi.advanceTimersByTime(1);
  expect(gate.availability()).toEqual({state:'ready'});
  vi.setSystemTime(1);
  expect(gate.availability()).toEqual({state:'ready'});
});

it.each([401,402] as const)('keeps a provider offline after %s until enrollment replacement',status=>{
  vi.useFakeTimers();vi.setSystemTime(1000);
  const gate=createProviderBreaker();
  gate.observeFailure(429);
  gate.observeFailure(status);
  vi.advanceTimersByTime(600_000);
  gate.observeFailure('timeout');
  expect(gate.availability()).toEqual({state:'offline',reason:status});
  expect(createProviderBreaker().availability()).toEqual({state:'ready'});
});
