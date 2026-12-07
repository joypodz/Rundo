import {z} from 'zod';

export const MockScheduleInstallation='rundo-mock-schedule';
export const MockScheduleRequest=z.strictObject({
  requestId:z.uuid(),mode:z.literal('readonly'),prompt:z.string().trim().min(1).max(3000),
  intervalSeconds:z.number().int().min(5).max(86_400),maxRuns:z.number().int().min(1).max(8),
});
export type MockScheduleRequest=z.infer<typeof MockScheduleRequest>;
