// Rehearsal contracts reuse live schemas without entering the production import graph.
import {z} from 'zod';
import {Identity as Id,InboundText as Text} from '../../../packages/protocol/src/channel/ingress.ts';
import {ArtifactReferences} from '../../../packages/protocol/src/index.ts';
import {AgentName} from '../../../packages/protocol/src/agent/manifest.ts';
export * from '../../../packages/protocol/src/index.ts';

export const MockTransportAck=z.strictObject({externalId:z.string().regex(/^[a-zA-Z0-9:_-]{1,128}$/)});
export const MockTransportEvent=z.strictObject({
  externalId:MockTransportAck.shape.externalId,seq:z.number().int().positive(),
  state:z.enum(['running','succeeded','failed','cancelled']),
});
export type MockTransportEvent=z.infer<typeof MockTransportEvent>;
export const MockCompletionIntent=z.strictObject({
  externalId:MockTransportAck.shape.externalId,seq:MockTransportEvent.shape.seq,operation:z.literal('request-completion'),
});

export const MockChildRequest=z.strictObject({requestId:Id,prompt:Text,artifactRefs:ArtifactReferences.optional()});
export type MockChildRequest=z.infer<typeof MockChildRequest>;

export const MockChannelSource=Object.freeze({channel:'slack',installation:'rundo-mock'} as const);
export const ProtocolFixtureSources=Object.freeze({
  github:Object.freeze({channel:'github',installation:'github-fixture'} as const),
  slack:Object.freeze({channel:'slack',installation:'slack-fixture'} as const),
  feishu:Object.freeze({channel:'feishu',installation:'feishu-fixture'} as const),
  telegram:Object.freeze({channel:'telegram',installation:'telegram-fixture'} as const),
});
export type PreviewReceiptScope=typeof MockChannelSource|typeof ProtocolFixtureSources[keyof typeof ProtocolFixtureSources];

export { MockDeviceRequest, MockDeviceReply, MockDeviceOfferRequest, MockDeviceBatchMax } from './mock-device.ts';
export { MockPairRequest, MockPairReply, MockDeviceGrantReply } from './mock-pair.ts';
export { MockArtifact } from './mock-artifact.ts';
export {MockScheduleInstallation,MockScheduleReply,MockScheduleRequest} from './mock-schedule.ts';

export {PreviewCapabilities} from './preview-capabilities.ts';
export const MockFragmentPrefix='rundo:fragment:';

export const WebChannelSource=Object.freeze({channel:'web',installation:'preview',thread:'web-console'} as const);

export { MockWorkspaceRiskRequest, assessMockWorkspaceRisk } from './workspace-risk.ts';

export {MockWebDirectPrefix,MockWebDirectRequest,MockWebPlanPrefix,MockWebPlanCreate,MockWebPlanEdit,MockWebPlanConfirm} from './mock-web-plan.ts';

export {MockWebProjectPrefix,MockWebProjectId,MockWebProjectTask,MockWebReferencedPrefix,MockWebReferencedTask,MockWebAgentName} from './mock-web-project.ts';

/** Inert metadata saved by Web. It cannot be used to start an Agent. */
export const WebMockAgentDeclaration=z.strictObject({
  name:AgentName,
  driver:z.literal('acp'),
  runtime:z.literal('local'),
  capabilities:z.strictObject({
    tags:z.array(AgentName).max(32),supportsSteer:z.boolean(),costTier:z.enum(['low','medium','high']),
  }),
  authPresentation:z.strictObject({
    authType:z.enum(['native-login','api-key','oauth','bearer-header']),
    fields:z.array(z.strictObject({kind:z.enum(['secret','url','text']),required:z.boolean()})).max(8),
  }).optional(),
});
export type WebMockAgentDeclaration=z.infer<typeof WebMockAgentDeclaration>;
