import {z} from 'zod';

const base={v:z.literal(1),nodeId:z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/)};
export const MockPairRequest=z.discriminatedUnion('op',[
  z.strictObject({...base,op:z.literal('issue')}),
  z.strictObject({...base,op:z.literal('redeem'),challengeId:z.uuid(),code:z.string().regex(/^[0-9]{6}$/)}),
  z.strictObject({...base,op:z.literal('status')}),
]);
export type MockPairRequest=z.infer<typeof MockPairRequest>;
