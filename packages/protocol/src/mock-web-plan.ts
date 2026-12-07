import {z} from 'zod';

export const MockWebPlanPrefix='rundo:web-plan:';
export const MockWebDirectPrefix='rundo:web-direct:';
const node=z.enum(['local','cloud']);
export const MockWebPlanCreate=z.strictObject({
  requestId:z.uuid(), prompt:z.string().trim().min(1).max(4000),
});
export const MockWebDirectRequest=z.strictObject({requestId:z.uuid(),prompt:z.string().trim().min(1).max(12_000)});
export type MockWebDirectRequest=z.infer<typeof MockWebDirectRequest>;
const revision=z.strictObject({revision:z.number().int().min(1).max(1000),digest:z.string().regex(/^[a-f0-9]{64}$/)});
export const MockWebPlanEdit=revision.extend({
  choices:z.array(z.strictObject({id:z.enum(['inspect','prepare','check']),enabled:z.boolean(),node})).length(3),
});
export const MockWebPlanConfirm=revision.extend({requestId:z.uuid()});
export type MockWebPlanCreate=z.infer<typeof MockWebPlanCreate>;
export type MockWebPlanEdit=z.infer<typeof MockWebPlanEdit>;
export type MockWebPlanConfirm=z.infer<typeof MockWebPlanConfirm>;
