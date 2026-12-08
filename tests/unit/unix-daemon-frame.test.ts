import {expect,it} from 'vitest';
import {isDaemonHealthFrame} from '../../apps/cli/src/daemon/unix-ipc.ts';

it('only an exact bounded authenticated health request qualifies',()=>{
  const token='1'.repeat(64),expected=Buffer.from(token,'ascii');
  const frame=(data:object)=>Buffer.from(JSON.stringify(data)+'\n');
  expect(isDaemonHealthFrame(frame({token,op:'ping'}),expected)).toBe(true);
  expect(isDaemonHealthFrame(frame({token:'0'.repeat(64),op:'ping'}),expected)).toBe(false);
  expect(isDaemonHealthFrame(frame({token,op:'run'}),expected)).toBe(false);
  expect(isDaemonHealthFrame(frame({token,op:'ping',path:'/fixture'}),expected)).toBe(false);
  expect(isDaemonHealthFrame(Buffer.concat([frame({token,op:'ping'}),frame({token,op:'ping'})]),expected)).toBe(false);
  expect(isDaemonHealthFrame(Buffer.alloc(1025),expected)).toBe(false);
  expect(isDaemonHealthFrame(Buffer.from([255,10]),expected)).toBe(false);
});
