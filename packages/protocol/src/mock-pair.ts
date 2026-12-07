import {z} from 'zod';

const base={v:z.literal(1),nodeId:z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/)};
export const MockPairRequest=z.discriminatedUnion('op',[
  z.strictObject({...base,op:z.literal('issue')}),
  z.strictObject({...base,op:z.literal('redeem'),challengeId:z.uuid(),code:z.string().regex(/^[0-9]{6}$/)}),
  z.strictObject({...base,op:z.literal('status')}),
  z.strictObject({...base,op:z.literal('revoke')}),
]);
export type MockPairRequest=z.infer<typeof MockPairRequest>;

export const MockPairReply={
  issue:z.strictObject({kind:z.literal('issued'),challengeId:z.uuid(),code:z.string().regex(/^[0-9]{6}$/),
    expiresAt:z.number().int().positive()}),
  status:z.strictObject({kind:z.literal('status'),paired:z.boolean()}),
  revoke:z.strictObject({kind:z.literal('revoked'),revoked:z.boolean()}),
  redeem:z.strictObject({kind:z.literal('paired'),nodeId:base.nodeId}),
};
