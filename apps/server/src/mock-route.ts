import {z} from 'zod';

const Feature=z.enum(['recovery','cancellation','steering']);
type Feature=z.infer<typeof Feature>;
const Location=z.enum(['local','hosted']);
type Location=z.infer<typeof Location>;
const AgentId=z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const MockRouteRequest=z.strictObject({
  agentId:AgentId.optional(),execution:Location.optional(),
  requires:z.array(Feature).max(3).refine(list=>new Set(list).size===list.length).default([]),
});
type MockRouteRequest=z.infer<typeof MockRouteRequest>;

export type MockOffer={id:string;execution:Location;features:readonly Feature[];authorized:boolean;available:boolean};

export function chooseMockRoute(offers:readonly MockOffer[],request:MockRouteRequest){
  // Explicit constraints narrow the selection; no fallback may bypass availability or user authority.
  const valid=offers.filter(offer=>offer.authorized&&offer.available&&
    (!request.agentId||offer.id===request.agentId)&&(!request.execution||offer.execution===request.execution)&&
    request.requires.every(feature=>offer.features.includes(feature)));
  let best:MockOffer|undefined;
  for(const candidate of valid){
    if(!best||candidate.features.length<best.features.length||
      (candidate.features.length===best.features.length&&candidate.id<best.id))best=candidate;
  }
  return best?{agentId:best.id,execution:best.execution}:undefined;
}
