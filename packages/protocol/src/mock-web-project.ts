import {z} from 'zod';

export const MockWebProjectPrefix='rundo:web-project:';
export const MockWebProjectId=z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const artifactRef=z.string().refine(ref=>ref.startsWith('artifact://')&&z.uuid().safeParse(ref.slice(11)).success);
export const MockWebProjectTask=z.strictObject({
  requestId:z.uuid(),projectId:MockWebProjectId,prompt:z.string().trim().min(1).max(12_000),
  artifactRefs:z.array(artifactRef).max(3).refine(refs=>new Set(refs).size===refs.length).optional(),
});
export type MockWebProjectTask=z.infer<typeof MockWebProjectTask>;
