import { z } from 'zod';

const Id=z.string().trim().min(1).max(128);
const Text=z.string().trim().min(1).max(12_000);
export const Principal=z.strictObject({tenant:Id,actor:Id});
export type Principal=z.infer<typeof Principal>;
export const Inbound=z.strictObject({
  channel:z.enum(['web','cli','github','feishu','slack','telegram','vscode']),
  installation:Id,thread:Id,messageId:Id,text:Text
});
export type Inbound=z.infer<typeof Inbound>;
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
export const RemoteStatus=z.discriminatedUnion('state',[
  z.strictObject({state:z.literal('running')}),
  z.strictObject({state:z.literal('succeeded'),summary:Text}),
  z.strictObject({state:z.literal('failed'),summary:Text}),
  z.strictObject({state:z.literal('cancelled')})
]);
export type RemoteStatus=z.infer<typeof RemoteStatus>;
export const MockTransportAck=z.strictObject({externalId:z.string().regex(/^[a-zA-Z0-9:_-]{1,128}$/)});
export const MockTransportEvent=z.strictObject({
  externalId:MockTransportAck.shape.externalId,seq:z.number().int().positive(),
  state:z.enum(['running','succeeded','failed','cancelled']),
});
export type MockTransportEvent=z.infer<typeof MockTransportEvent>;
export const MockCompletionIntent=z.strictObject({
  externalId:MockTransportAck.shape.externalId,seq:MockTransportEvent.shape.seq,operation:z.literal('request-completion'),
});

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
export const MockChildRequest=z.strictObject({requestId:Id,prompt:Text,artifactRefs:ArtifactReferences.optional()});
export type MockChildRequest=z.infer<typeof MockChildRequest>;

export const SessionOperation=z.discriminatedUnion('op',[
  z.strictObject({op:z.literal('spawn'),parentRunId:Id,workspaceId:Id,agentId:Id,prompt:Text}),
  z.strictObject({op:z.literal('send'),runId:Id,text:Text}),
  z.strictObject({op:z.literal('read'),runId:Id}),
  z.strictObject({op:z.literal('await'),runIds:z.array(Id).min(1).max(10),seconds:z.number().int().min(1).max(60)}),
  z.strictObject({op:z.literal('close'),runId:Id})
]);

export const MockChannelSource=Object.freeze({channel:'slack',installation:'rundo-mock'} as const);
export const ProtocolFixtureSources=Object.freeze({
  github:Object.freeze({channel:'github',installation:'github-fixture'} as const),
  slack:Object.freeze({channel:'slack',installation:'slack-fixture'} as const),
  feishu:Object.freeze({channel:'feishu',installation:'feishu-fixture'} as const),
  telegram:Object.freeze({channel:'telegram',installation:'telegram-fixture'} as const),
});
export type PreviewReceiptScope=typeof MockChannelSource|typeof ProtocolFixtureSources[keyof typeof ProtocolFixtureSources];
export const ExternalScope=z.strictObject({
  tenant:Id,channel:z.enum(['github','feishu','slack','telegram']),installation:Id
});
export type ExternalScope=z.infer<typeof ExternalScope>;
export const TerminalRunState=z.enum(['succeeded','failed','cancelled']);
export type TerminalRunState=z.infer<typeof TerminalRunState>;

export { AgentManifest, AgentName, WebMockAgentDeclaration } from './agent.ts';
export { MockDeviceRequest, MockDeviceReply, MockDeviceOfferRequest, MockDeviceBatchMax } from './mock-device.ts';
export { MockPairRequest, MockPairReply, MockDeviceGrantReply } from './mock-pair.ts';
export { MockArtifact } from './mock-artifact.ts';
export {MockScheduleInstallation,MockScheduleReply,MockScheduleRequest} from './mock-schedule.ts';
export {ChannelApprovalCard,ChannelApprovalCardInput,ChannelCardAction} from './channel-view.ts';
export {PreviewCapabilities} from './preview-capabilities.ts';
export const MockFragmentPrefix='rundo:fragment:';

export const WebChannelSource=Object.freeze({channel:'web',installation:'preview',thread:'web-console'} as const);
export { MockWorkspaceRiskRequest, assessMockWorkspaceRisk, protectedWorkspaceSegment } from './workspace-risk.ts';
export {MockWebDirectPrefix,MockWebDirectRequest,MockWebPlanPrefix,MockWebPlanCreate,MockWebPlanEdit,MockWebPlanConfirm} from './mock-web-plan.ts';
export {MockWebProjectPrefix,MockWebProjectId,MockWebProjectTask,MockWebReferencedPrefix,MockWebReferencedTask,MockWebAgentName} from './mock-web-project.ts';
