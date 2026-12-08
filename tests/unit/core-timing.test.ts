import {afterEach,expect,it,vi} from 'vitest';
import {childLeaseAfterRenewal,childLeaseAtStart,messageWindowDueAt} from '../../packages/core/src/index.ts';

afterEach(()=>vi.useRealTimers());
it('bounds repeated inbound messages by the same first-message window',()=>{
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  const first=Date.now();
  expect(messageWindowDueAt(first,Date.now())).toBe(11_500);
  vi.advanceTimersByTime(900);
  expect(messageWindowDueAt(first,Date.now())).toBe(12_000);
  vi.advanceTimersByTime(700);
  expect(messageWindowDueAt(first,Date.now())).toBe(12_000);
  expect(()=>messageWindowDueAt(first,first-1)).toThrow();
});

it('caps a five-minute lease by both the parent and the hard deadline',()=>{
  vi.useFakeTimers();
  vi.setSystemTime(1_000);
  expect(childLeaseAtStart(Date.now())).toEqual({expiresAt:301_000,deadline:1_801_000});
  expect(childLeaseAtStart(Date.now(),12_000,25_000)).toEqual({expiresAt:12_000,deadline:25_000});
  vi.advanceTimersByTime(10_000);
  expect(childLeaseAfterRenewal(Date.now(),25_000,13_000)).toBe(13_000);
  expect(childLeaseAfterRenewal(Date.now(),12_000)).toBe(12_000);
});
