import {z} from 'zod';

export const PreviewCapabilities=z.strictObject({
  v:z.literal(1),mode:z.literal('mock-only'),storage:z.enum(['sqlite','postgres']).default('sqlite'),
  driver:z.strictObject({
    id:z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),protocolVersion:z.number().int().min(1).max(65535),
    recovery:z.boolean(),cancellation:z.boolean(),steering:z.boolean(),
  }),
  local:z.strictObject({
    children:z.boolean(),devices:z.boolean(),deviceWebSocket:z.boolean(),deviceOffers:z.boolean(),pairing:z.boolean(),
    pairedDevicesRequired:z.boolean(),schedules:z.boolean(),scheduleSnapshots:z.literal(true).optional(),artifacts:z.boolean(),agentCatalog:z.boolean().optional(),webAgentDeclarations:z.boolean().optional(),workbookNotes:z.boolean().optional(),channelFixture:z.boolean(),githubFixture:z.literal(true).optional(),imFragments:z.boolean(),fastText:z.boolean(),hostedReservations:z.boolean(),hostedCredentialRehearsal:z.boolean().optional(),workspaceAliases:z.boolean().optional(),agentCallbacks:z.boolean(),mockCompletionIntent:z.literal(true).optional(),
  }).refine(local=>!local.githubFixture||local.channelFixture),
  realProviders:z.literal(false),
});
