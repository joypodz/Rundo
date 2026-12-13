import { z } from 'zod';
import {RemoteStatus} from './execution.ts';
export {RemoteStatus} from './execution.ts';

import {Identity as Id,InboundText as Text,Principal} from './channel/ingress.ts';
export {Principal,Inbound,ExternalScope} from './channel/ingress.ts';

export const ApprovalDecision=z.strictObject({
  approvalId:Id,actionDigest:z.string().regex(/^[0-9a-f]{64}$/),decision:z.enum(['approve','reject'])
});
export type ApprovalDecision=z.infer<typeof ApprovalDecision>;
export const AgentConnection=z.strictObject({
  id:Id,adapter:Id,credentialRef:Id.optional(),execution:z.enum(['local','hosted'])
});
export const Runner=z.strictObject({
  id:Id,kind:z.enum(['local','cloud-sandbox']),workspaces:z.array(Id).max(100)
});
export const RunState=z.enum(['queued','submitting','running','cancel_requested','succeeded','failed','cancelled']);
export type RunState=z.infer<typeof RunState>;
const envelope={v:z.literal(1),seq:z.number().int().nonnegative(),runId:Id};
export const TunnelPacket=z.discriminatedUnion('type',[
  z.strictObject({...envelope,type:z.literal('dispatch'),agentId:Id,workspaceId:Id,prompt:Text}),
  z.strictObject({...envelope,type:z.literal('ack'),receivedSeq:z.number().int().nonnegative()}),
  z.strictObject({...envelope,type:z.literal('cancel')}),
  z.strictObject({...envelope,type:z.literal('progress'),text:Text}),
  z.strictObject({...envelope,type:z.literal('status'),status:RemoteStatus})
]);
export const ArtifactReferences=z.array(z.string().regex(/^artifact:\/\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/))
  .max(8).refine(refs=>new Set(refs).size===refs.length);
export const SessionOperation=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('spawn'),parentRunId:Id,workspaceId:Id,agentId:Id,prompt:Text}),
  z.strictObject({op:z.literal('send'),runId:Id,text:Text}),
  z.strictObject({op:z.literal('read'),runId:Id}),
  z.strictObject({op:z.literal('await'),runIds:z.array(Id).min(1).max(10),seconds:z.number().int().min(1).max(60)}),
  z.strictObject({op:z.literal('close'),runId:Id})
]);

export {TerminalRunState} from './execution.ts';

export { AgentManifest, AgentName } from './agent/manifest.ts';
export {ChannelApprovalCard,ChannelApprovalCardInput,ChannelCardAction} from './channel/view.ts';
export {protectedWorkspaceSegment} from './workspace/protected.ts';

/** Device reports are observations, never authoritative task transitions. */
export const deviceTaskPhases=['running','succeeded','failed','cancelled'] as const;
export const deviceTunnelCommandKinds=['TASK_DISPATCH','TASK_STEER','TASK_CANCEL','TASK_OBSERVE'] as const;
export const deviceEventKinds=['accepted','refused','finished',...deviceTaskPhases] as const;

export {RuntimeEnvironmentSchema,parseRuntimeEnvironment,type RuntimeEnvironment} from './config/environment.ts';
export {webExtensionV1,webExtensionCommand,webManifestProblem,webPackageId,type WebExtensionV1,type WebExtensionCommand} from './web-extension.ts';
export {localAgentId,localAgentLabel,agentChoice,type AgentChoice} from './agent-choice.ts';
