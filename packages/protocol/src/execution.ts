import {z} from 'zod';

// Keep the production worker's status parser separate from preview protocol fixtures.
// Owner-visible fixed guidance, never populated from an ACP error message or account data.
export const acpLoginRequiredSummary='未发送任务提示：本机 Agent 要求登录。请在运行该 Agent 的电脑上完成登录，再重新提交任务。';
export const acpUnsentSummary='未发送任务提示，启动条件已变更。请重新核对。';
export const acpSessionToolsUnavailable='未发送任务提示。编排需要 Agent 在会话建立时连接并发现会话工具。请检查接入，或新建普通任务。';
// Fixed copy only. The transport reports which operation it entered, never the
// exception, account, file path, tool arguments or provider response.
export type AcpPreparation='connection'|'authentication'|'session'|'title';
export type AcpLivePhase=AcpPreparation|'sending'|'awaiting-output'|'retrying'|'unconfirmed';
export type AcpRefusal=AcpPreparation|'session-tools'|'expired';
const unsentNotices:Readonly<Record<AcpRefusal,string>>=Object.freeze({
  connection:'消息未发出。没能连接本机 Agent，请检查程序和工作区是否可用。',
  authentication:'消息未发出。没能确认登录状态，请检查连接和本机 Agent 的登录状态。',
  session:'消息未发出。本机 Agent 未能建立会话，请检查连接和默认模型配置。',
  title:'消息未发出。Codex 未确认会话标题，请检查连接和适配器版本。',
  'session-tools':acpSessionToolsUnavailable,
  expired:'消息未发出。启动许可已到期，请检查连接后重新发送。'
});
export function acpRefusalSummary(reason?:AcpRefusal){
  return reason&&Object.hasOwn(unsentNotices,reason)?unsentNotices[reason]:acpUnsentSummary;
}
const knownUnsent=new Set([acpLoginRequiredSummary,acpUnsentSummary,...Object.values(unsentNotices)]);
export const isAcpUnsentNotice=(value:unknown)=>typeof value==='string'&&knownUnsent.has(value);

/** The append-only cursors exposed to chat, the ledger and the local driver
 * share this contract. The byte ceiling counts only visible UTF-8 text. */
export const outputRetention=Object.freeze({maxBytes:32_000,maxFrames:128,pageSize:32});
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
