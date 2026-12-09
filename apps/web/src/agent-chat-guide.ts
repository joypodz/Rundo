export type ChatTopic='status'|'approval'|'guide';
export type WebTaskCounts=Readonly<{pending:number;running:number;succeeded:number;other:number;total:number}>;

/** Browser-local product help: no transport, model, implicit delegation, or workspace access. */
export function answerRundoQuestion(text:string,previous:ChatTopic|undefined,counts:WebTaskCounts):{topic?:ChatTopic;answer:string}{
  const question=text.trim().toLowerCase();
  const continued=/^(其中|那|这些|这几个|上面|刚才|还有|它们|那要|所以)/.test(question);
  const status=/(进度|状态|执行中|在跑|运行中|做完|完成|取消|几个任务|多少任务|后台.*任务)/.test(question);
  const approval=/(审批|批准|审核|确认执行|权限)/.test(question);
  if(/(怎么|如何|请|帮).*(取消|停止)|(取消|停止).*(怎么|如何)/.test(question)&&!/(几个|多少|哪些)/.test(question))
    return {topic:'guide',answer:'问答不会停止任务。请从最近任务打开对应项，明确点「请求取消」。请求发出后，仍要等执行端确认。'};
  if(approval&&!(continued&&previous==='status')&&!/(几个|多少|哪些|有没有)/.test(question)){
    return {topic:'approval',answer:'普通问答不会创建任务，不需要审批。只有明确点「交给 Agent」才会提交一条待审批任务。批准后，切换对话或关闭网页不会取消它。'};
  }
  if(status||approval||(continued&&previous==='status')){
    let answer='从当前载入的 Web 任务来看，';
    if(!counts.total)answer+='还没有任务记录。';
    else if(continued&&previous==='status'&&/做完|完成|成功/.test(question))answer+='其中已完成 '+counts.succeeded+' 项。';
    else if(continued&&previous==='status'&&/还在|在跑|运行/.test(question))answer+='其中有 '+counts.running+' 项正在启动、执行或等待停止确认。';
    else if(continued&&previous==='status'&&/审批|批准/.test(question))answer+='其中有 '+counts.pending+' 项尚未批准。';
    else answer+='共 '+counts.total+' 项：'+counts.pending+' 项待审批、'+counts.running+' 项在处理、'+counts.succeeded+' 项完成、'+counts.other+' 项处于其他状态。';
    return {topic:'status',answer};
  }
  if(/(^你好|^嗨|怎么用|如何开始|能做什么|新对话|刷新|切换|不打断|\bhelp\b)/.test(question)||(continued&&previous==='guide')){
    return {topic:'guide',answer:'你可以问我最近任务的状态，或者问审批怎么用。要实际执行，点「交给 Agent」。只要运行端还在运行，开新对话、切换任务或关闭网页都不会取消已批准的任务。'};
  }
  if(continued&&previous==='approval')return {topic:'approval',answer:'发送普通问答不会触发审批；后台执行必须明确委派，并保留原来的审批步骤。'};
  return {answer:'这里是 Rundo 的本机操作问答，尚未连接通用对话模型。这条消息没有建任务。可以问我「现在有多少任务在跑？」或「为什么需要审批？」。'};
}
