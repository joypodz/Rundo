import {z} from 'zod';

export const MockScheduleInstallation='rundo-mock-schedule';
export const MockScheduleRequest=z.strictObject({
  requestId:z.uuid(),mode:z.enum(['readonly','observe']),prompt:z.string().trim().min(1).max(3000),
  intervalSeconds:z.number().int().min(5).max(86_400),maxRuns:z.number().int().min(1).max(8),
});
export type MockScheduleRequest=z.infer<typeof MockScheduleRequest>;

const item=z.strictObject({
  id:z.uuid(),mode:z.enum(['readonly','observe']),
  intervalSeconds:MockScheduleRequest.shape.intervalSeconds,maxRuns:MockScheduleRequest.shape.maxRuns,
  issuedRuns:z.number().int().min(0).max(8),state:z.enum(['scheduled','stopped','complete']),
  nextAt:z.number().int().positive().nullable(),lastTaskId:z.uuid().nullable(),
}).refine(value=>value.issuedRuns<=value.maxRuns&&(value.state==='scheduled')===(value.nextAt!==null));
export const MockScheduleReply={
  list:z.strictObject({schedules:z.array(item).max(16)}),
  add:z.strictObject({schedule:item,duplicate:z.boolean()}),
  stop:z.strictObject({schedule:item}),
};
