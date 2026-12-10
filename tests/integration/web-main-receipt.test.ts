import {expect,it} from 'vitest';
import {withWebReceiptLab} from '../helpers/web-receipt-lab.ts';

it.skipIf(process.getuid===undefined)('returns a durable Web receipt during a blocked real stdio turn and parks a new approval before trying the last, now-unavailable node',async()=>{
  await withWebReceiptLab(async lab=>{
    await lab.blockWorker();
    expect(lab.workerStillBlocked()).toBe(true);
    const busy=await lab.submit();
    expect(busy.receipt).toMatchObject({executionAvailability:'registered',task:{state:'queued',approval:{state:'pending'}}});
    expect((await lab.submit(busy.input,true)).receipt.task.id).toBe(busy.receipt.task.id);
    expect((await lab.get(busy.receipt.task.id)).approval.id).toBe(busy.receipt.task.approval.id);
    // This observation must happen before the test opens the provider barrier. A timing
    // guess (or an early receipt that wasn't committed to SQLite) cannot satisfy it.
    expect(lab.workerStillBlocked()).toBe(true);
    expect(lab.binds).toHaveLength(1);
    await lab.releaseWorker();
    await lab.revokeLastNodeAndBlockProbe();
    const offline=await lab.submit();
    expect(offline.receipt).toMatchObject({executionAvailability:'no_executor',task:{state:'queued',approval:{state:'pending'}}});
    expect((await lab.submit(offline.input,true)).receipt.task.id).toBe(offline.receipt.task.id);
    await lab.approve(offline.receipt.task);
    await lab.app.pump();
    expect(await lab.get(offline.receipt.task.id)).toMatchObject({state:'queued',approval:{state:'approved',id:offline.receipt.task.approval.id}});
    expect(lab.probeStillBlocked()).toBe(true);
    expect(lab.binds).toHaveLength(1);
    await lab.releaseProbe();
  });
},30_000);
