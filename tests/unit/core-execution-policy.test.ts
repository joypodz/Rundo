import assert from 'node:assert/strict';
import {test} from 'vitest';
import {decideExecutionTick} from '../../packages/core/src/index.ts';

const task={pendingApproval:false,recoveryLookup:false};
test('core separates queued approval expiry, atomic start, and uncertain attempt recovery',()=>{
  assert.deepEqual(decideExecutionTick({...task,state:'queued',pendingApproval:true}),{kind:'expire-approval',claimRecovery:false});
  assert.deepEqual(decideExecutionTick({...task,state:'queued'}),{kind:'try-start',claimRecovery:false});
  assert.deepEqual(decideExecutionTick({...task,state:'submitting'}),{kind:'defer-recovery',claimRecovery:true});
  assert.deepEqual(decideExecutionTick({...task,state:'submitting',recoveryLookup:true}),{kind:'lookup-start',claimRecovery:true});
});

test('core polls only an already-attached execution, never turns cancellation or terminal state into a start',()=>{
  for(const state of ['running','cancel_requested']){
    assert.deepEqual(decideExecutionTick({...task,state,externalId:'original-execution'}),{
      kind:'poll-existing',claimRecovery:true,externalId:'original-execution',
    });
    assert.deepEqual(decideExecutionTick({...task,state}),{kind:'noop',claimRecovery:true});
  }
  for(const state of ['succeeded','failed','cancelled','unknown']){
    assert.deepEqual(decideExecutionTick({...task,state,externalId:'old'}),{kind:'noop',claimRecovery:false});
  }
});
