import {z} from 'zod';

export const Identity=z.string().trim().min(1).max(128);
export const InboundText=z.string().trim().min(1).max(12_000);
export const Principal=z.strictObject({tenant:Identity,actor:Identity});
export type Principal=z.infer<typeof Principal>;
export const Inbound=z.strictObject({
  channel:z.enum(['web','cli','github','feishu','slack','telegram','dingtalk','vscode']),
  installation:Identity,thread:Identity,messageId:Identity,text:InboundText,
});
export type Inbound=z.infer<typeof Inbound>;
export const ExternalScope=z.strictObject({
  tenant:Identity,channel:z.enum(['github','feishu','slack','telegram']),installation:Identity,
});
export type ExternalScope=z.infer<typeof ExternalScope>;
