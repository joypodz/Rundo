import {z} from '../../../../apps/server/test-dependencies.ts';

const Feature=z.enum(['recovery','cancellation','steering']);
type Feature=z.infer<typeof Feature>;
const Location=z.enum(['local','hosted']);
type Location=z.infer<typeof Location>;
const AgentId=z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const MockRouteRequest=z.strictObject({
  agentId:AgentId.optional(),execution:Location.optional(),nodeId:AgentId.optional(),
  requires:z.array(Feature).max(3).refine(list=>new Set(list).size===list.length).default([]),
}).refine(value=>!value.nodeId||value.execution!=='hosted');
type MockRouteRequest=z.infer<typeof MockRouteRequest>;

export type MockOffer={id:string;execution:Location;nodeId?:string;features:readonly Feature[];authorized:boolean;available:boolean};

export function chooseMockRoute(offers:readonly MockOffer[],request:MockRouteRequest){
  // Explicit constraints narrow the selection; no fallback may bypass availability or user authority.
  const valid=offers.filter(offer=>offer.authorized&&offer.available&&
    (!request.agentId||offer.id===request.agentId)&&(!request.execution||offer.execution===request.execution)&&
    (!request.nodeId||(offer.execution==='local'&&offer.nodeId===request.nodeId))&&
    request.requires.every(feature=>offer.features.includes(feature)));
  let best:MockOffer|undefined;
  for(const candidate of valid){
    if(!best||candidate.features.length<best.features.length||
      (candidate.features.length===best.features.length&&
        (candidate.id<best.id||(candidate.id===best.id&&(candidate.nodeId??'')<(best.nodeId??'')))))best=candidate;
  }
  return best?{agentId:best.id,execution:best.execution,...(best.nodeId&&{nodeId:best.nodeId})}:undefined;
}
