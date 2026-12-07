import {z} from 'zod';

export const MockWebProjectPrefix='rundo:web-project:';
export const MockWebProjectId=z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
export const MockWebProjectTask=z.strictObject({
  requestId:z.uuid(),projectId:MockWebProjectId,prompt:z.string().trim().min(1).max(12_000),
});
export type MockWebProjectTask=z.infer<typeof MockWebProjectTask>;
