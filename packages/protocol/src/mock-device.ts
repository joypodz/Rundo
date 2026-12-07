import { z } from 'zod';

const base={v:z.literal(1),nodeId:z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/)};
const connected={...base,leaseId:z.uuid()};
const seq=z.number().int().min(0).max(2_147_483_647);
const deviceState=z.enum(['idle','busy']);
export const MockDeviceBatchMax=12;
const batch=z.array(z.strictObject({seq:seq.min(1),state:deviceState})).min(1).max(MockDeviceBatchMax)
  .refine(entries=>entries.every((row,index)=>index===0||row.seq===entries[index-1]!.seq+1));
const checkpoint=z.enum(['started','progress','finished','withdrawn']);
export const MockDeviceRequest=z.discriminatedUnion('op',[
  z.strictObject({...base,op:z.literal('register'),requestId:z.uuid()}),
  z.strictObject({...connected,op:z.literal('heartbeat')}),
  z.strictObject({...connected,op:z.literal('resume'),after:seq}),
  z.strictObject({...connected,op:z.literal('snapshot')}),
  z.strictObject({...connected,op:z.literal('offers')}),
  z.strictObject({...connected,op:z.literal('offer_ack'),offerId:z.uuid()}),
  z.strictObject({...connected,op:z.literal('offer_state'),offerId:z.uuid()}),
  z.strictObject({...connected,op:z.literal('offer_report'),offerId:z.uuid(),seq:seq.min(1).max(16),checkpoint}),
  z.strictObject({...connected,op:z.literal('status'),seq:seq.min(1),state:deviceState}),
  z.strictObject({...connected,op:z.literal('status_batch'),entries:batch}),
]);
export type MockDeviceRequest=z.infer<typeof MockDeviceRequest>;
export const MockDeviceOfferRequest=z.strictObject({...base,requestId:z.uuid(),taskId:z.uuid()});
export type MockDeviceOfferRequest=z.infer<typeof MockDeviceOfferRequest>;

const v={v:z.literal(1)};
export const MockDeviceReply={
  register:z.strictObject({...v,leaseId:z.uuid(),expiresAt:z.number().int().positive()}),
  offers:z.strictObject({...v,offers:z.array(z.strictObject({
    id:z.uuid(),taskId:z.uuid(),expiresAt:z.number().int().positive(),
  })).max(4)}),
  snapshot:z.strictObject({...v,nextAfter:seq,state:z.enum(['idle','busy']).nullable()}),
  offerAck:z.strictObject({...v,offerId:z.uuid(),duplicate:z.boolean()}),
  offerReport:z.strictObject({...v,offerId:z.uuid(),ack:seq.min(1).max(16),duplicate:z.boolean(),mockOnly:z.literal(true)}),
  offerState:z.strictObject({...v,offerId:z.uuid(),state:z.enum(['offered','accepted','withdrawn']),mockOnly:z.literal(true)}),
  status:z.strictObject({...v,ack:seq.min(1),duplicate:z.boolean()}),
  resume:z.strictObject({...v,nextAfter:seq,
    events:z.array(z.strictObject({seq:seq.min(1),state:z.enum(['idle','busy'])})).max(64)}),
  error:z.strictObject({...v,error:z.enum([
    'unpaired','task_unavailable','offer_unavailable','request_conflict','offline','leased','capacity','cursor_expired','sequence_conflict','invalid_message','bind_required','unavailable',
  ])}),
};
