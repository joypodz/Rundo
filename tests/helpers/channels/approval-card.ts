import {ChannelApprovalCard,ChannelApprovalCardInput} from '../../../packages/protocol/src/index.ts';

const labels={approve:'批准',reject:'拒绝'} as const;
export function formatMockApprovalCard(provider:string,thread:string,metadata:unknown){
  const input=ChannelApprovalCardInput.parse(metadata);
  const {taskId,approvalId,actionDigest,expiresAt}=input;
  // Strict projection: no source message, model text, URL or provider secret can
  // become a card field. Actions are instructions for the local Mock API only.
  const card=ChannelApprovalCard.parse({
    kind:'approval_card',provider,title:'Rundo 模拟任务待审批',taskId,expiresAt,
    actions:(['approve','reject'] as const).map(decision=>({
      label:labels[decision],payload:{thread,taskId,approvalId,actionDigest,decision},
    })),
  });
  const encoded=JSON.stringify(card);
  if([...encoded].length>4000||Buffer.byteLength(encoded)>15*1024)throw Error('模拟审批卡片过大');
  return card;
}
