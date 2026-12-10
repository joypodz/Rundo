import {z} from 'zod';

// Keep the production worker's status parser separate from preview protocol fixtures.
// Owner-visible fixed guidance, never populated from an ACP error message or account data.
export const acpLoginRequiredSummary='未发送任务提示：本机 Agent 要求登录。请在运行该 Agent 的电脑上完成登录，再重新提交任务。';
const Text=z.string().trim().min(1).max(12_000);
export const RemoteStatus=z.discriminatedUnion('state',[
  z.strictObject({state:z.literal('running')}),
  z.strictObject({state:z.literal('succeeded'),summary:Text}),
  z.strictObject({state:z.literal('failed'),summary:Text}),
  z.strictObject({state:z.literal('cancelled')})
]);
export type RemoteStatus=z.infer<typeof RemoteStatus>;

export const TerminalRunState=z.enum(['succeeded','failed','cancelled']);
export type TerminalRunState=z.infer<typeof TerminalRunState>;
