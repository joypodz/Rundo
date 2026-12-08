import { z } from 'zod';

export const AgentName = z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).max(64);
const EnvName = z.string().regex(/^[A-Z_][A-Z0-9_]*$/).max(128);
const Version = z.string().max(96).regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/);
const AuthField=z.strictObject({
  name:EnvName,kind:z.enum(['secret','url','text']),required:z.boolean().default(false),
});
const authFields=z.array(AuthField).max(8);
const AuthDeclaration=z.discriminatedUnion('authType',[
  z.strictObject({
    authType:z.literal('native-login'),fields:z.tuple([]).default([]),
    checkCommand:z.string().trim().min(1).max(512).regex(/^[^\r\n\x00]+$/).optional(),
    loginGuide:z.string().trim().min(1).max(512).optional(),
  }),
  z.strictObject({authType:z.literal('api-key'),fields:authFields}),
  z.strictObject({authType:z.literal('oauth'),fields:authFields}),
  z.strictObject({authType:z.literal('bearer-header'),fields:authFields}),
]);
// Installation is structured metadata, not an executable command string.
export const AgentInstallRecipe=z.discriminatedUnion('manager',[
  z.strictObject({manager:z.literal('brew'),packageName:z.string().max(128).regex(/^[a-z0-9][a-z0-9-]*$/)}),
  z.strictObject({manager:z.enum(['npm','pnpm']),packageName:z.string().max(128)
    .regex(/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/)}),
]);
export type AgentInstallRecipe=z.infer<typeof AgentInstallRecipe>;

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
  authSchema:AuthDeclaration.optional(),
};

const Endpoint = z.url({ protocol: /^https$/ }).refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash;
}, 'Use an HTTPS endpoint without embedded credentials, query, or fragment');

// The command text is metadata, not an executable shell command. Loading a manifest must never launch it.
export const AgentManifest = z.discriminatedUnion('driver', [
  z.strictObject({
    ...Profile, driver: z.literal('acp'), runtime: z.literal('local'),
    installRecipes:z.array(AgentInstallRecipe).max(8).optional(),
    entry: z.string().trim().min(1).max(1024).regex(/^[^\r\n\x00]+$/),
  }),
  z.strictObject({
    ...Profile,driver:z.literal('local-js'),runtime:z.literal('local'),
    entry:z.string().max(512).regex(/^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}\/){0,7}[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}\.(?:mjs|cjs)$/),
    sha256:z.string().regex(/^[a-f0-9]{64}$/),requiredEnv:z.tuple([]).default([]),authSchema:z.never().optional(),
  }),
  z.strictObject({ ...Profile, driver: z.literal('http-sse'), runtime: z.literal('cloud'), entry: Endpoint }),
  z.strictObject({ ...Profile, driver: z.literal('webhook'), runtime: z.literal('cloud'), entry: Endpoint }),
]).superRefine((manifest, ctx) => {
  if (new Set(manifest.capabilities.tags).size !== manifest.capabilities.tags.length) {
    ctx.addIssue({ code: 'custom', path: ['capabilities', 'tags'], message: 'Duplicate tag' });
  }
  if(manifest.driver==='acp'&&manifest.installRecipes){
    const unique=new Set(manifest.installRecipes.map(({manager,packageName})=>manager+':'+packageName));
    if(unique.size!==manifest.installRecipes.length)
      ctx.addIssue({code:'custom',path:['installRecipes'],message:'Duplicate installer recipe'});
  }
  if(manifest.driver==='local-js'&&manifest.capabilities.supportsSteer)
    ctx.addIssue({code:'custom',path:['capabilities','supportsSteer'],message:'Single-invocation plugins cannot steer'});
  const auth=manifest.authSchema;
  if(auth){
    if(auth.authType==='native-login'&&manifest.runtime!=='local')
      ctx.addIssue({code:'custom',path:['authSchema','authType'],message:'Native login is a local declaration only'});
    if(new Set(auth.fields.map(field=>field.name)).size!==auth.fields.length)
      ctx.addIssue({code:'custom',path:['authSchema','fields'],message:'Duplicate authentication field name'});
    if((auth.authType==='api-key'||auth.authType==='bearer-header')&&!auth.fields.some(field=>field.kind==='secret'))
      ctx.addIssue({code:'custom',path:['authSchema','fields'],message:'Missing secret field declaration'});
  }
  if (new Set(manifest.requiredEnv).size !== manifest.requiredEnv.length) {
    ctx.addIssue({ code: 'custom', path: ['requiredEnv'], message: 'Duplicate environment variable name' });
  }
});
export type AgentManifest = z.infer<typeof AgentManifest>;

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
