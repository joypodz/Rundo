import {z} from 'zod';

export const MockArtifact=z.strictObject({
  requestId:z.uuid(),
  name:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,60}\.(txt|log|diff|md|csv)$/),
  text:z.string().min(1).max(16_384).refine(value=>value.isWellFormed()&&new TextEncoder().encode(value).byteLength<=16_384&&!value.includes('\0')),
});
export type MockArtifact=z.infer<typeof MockArtifact>;
