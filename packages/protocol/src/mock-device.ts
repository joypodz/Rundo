import { z } from 'zod';

const base={v:z.literal(1),nodeId:z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/)};
const connected={...base,leaseId:z.uuid()};
const seq=z.number().int().min(0).max(2_147_483_647);
export const MockDeviceRequest=z.discriminatedUnion('op',[
  z.strictObject({...base,op:z.literal('register'),requestId:z.uuid()}),
  z.strictObject({...connected,op:z.literal('heartbeat')}),
  z.strictObject({...connected,op:z.literal('resume'),after:seq}),
  z.strictObject({...connected,op:z.literal('snapshot')}),
  z.strictObject({...connected,op:z.literal('status'),seq:seq.min(1),state:z.enum(['idle','busy'])}),
]);
export type MockDeviceRequest=z.infer<typeof MockDeviceRequest>;
