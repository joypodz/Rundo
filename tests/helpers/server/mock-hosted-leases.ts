import type {DatabaseSync} from 'node:sqlite';
import {MockHostedLeases} from '../../../apps/server/src/cloud-runner/mock-leases.ts';
import {MockSandboxProvider} from '../mock-sandbox.ts';

/** Each preview gets its own isolated fixture and the same injected clock as its leases. */
export function createMockHostedLeases(db:DatabaseSync,now=Date.now,taskBound=false){
  return new MockHostedLeases(db,new MockSandboxProvider(now),now,taskBound);
}
