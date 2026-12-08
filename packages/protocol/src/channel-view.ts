import {z} from 'zod';

export const ChannelApprovalCardInput=z.strictObject({
  taskId:z.uuid(),approvalId:z.uuid(),actionDigest:z.string().regex(/^[0-9a-f]{64}$/),
  expiresAt:z.number().int().positive().max(8_640_000_000_000_000),
});
export const ChannelCardAction=z.strictObject({
  taskId:ChannelApprovalCardInput.shape.taskId,approvalId:ChannelApprovalCardInput.shape.approvalId,
  actionDigest:ChannelApprovalCardInput.shape.actionDigest,thread:z.string().min(1).max(128),
  decision:z.enum(['approve','reject']),
});
export const ChannelApprovalCard=z.strictObject({
  kind:z.literal('approval_card'),provider:z.enum(['slack','feishu','telegram','github']),title:z.string().max(100),
  taskId:ChannelApprovalCardInput.shape.taskId,expiresAt:ChannelApprovalCardInput.shape.expiresAt,
  actions:z.array(z.strictObject({label:z.string().max(12),payload:ChannelCardAction})).length(2),
});
