import { z } from 'zod';

export const AgentName = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).max(64);
const EnvName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/).max(128);
const Version = z.string().max(96).regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/);
const Profile = {
  name: AgentName,
  displayName: z.string().trim().min(1).max(128),
  version: Version,
  capabilities: z.strictObject({
    tags: z.array(AgentName).max(32),
    supportsSteer: z.boolean(),
    costTier: z.enum(['low', 'medium', 'high']),
  }),
  requiredEnv: z.array(EnvName).max(32).default([]),
};

const Endpoint = z.url({ protocol: /^https$/ }).refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash;
}, 'Use an HTTPS endpoint without embedded credentials, query, or fragment');

// The command text is metadata, not an executable shell command. Loading a manifest must never launch it.
export const AgentManifest = z.discriminatedUnion('driver', [
  z.strictObject({
    ...Profile, driver: z.literal('acp'), runtime: z.literal('local'),
    entry: z.string().trim().min(1).max(1024).regex(/^[^\r\n\x00]+$/),
  }),
  z.strictObject({ ...Profile, driver: z.literal('http-sse'), runtime: z.literal('cloud'), entry: Endpoint }),
  z.strictObject({ ...Profile, driver: z.literal('webhook'), runtime: z.literal('cloud'), entry: Endpoint }),
]).superRefine((manifest, ctx) => {
  if (new Set(manifest.capabilities.tags).size !== manifest.capabilities.tags.length) {
    ctx.addIssue({ code: 'custom', path: ['capabilities', 'tags'], message: 'Duplicate tag' });
  }
  if (new Set(manifest.requiredEnv).size !== manifest.requiredEnv.length) {
    ctx.addIssue({ code: 'custom', path: ['requiredEnv'], message: 'Duplicate environment variable name' });
  }
});
export type AgentManifest = z.infer<typeof AgentManifest>;
