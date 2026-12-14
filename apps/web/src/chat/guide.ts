export type ChatTopic='status'|'approval'|'guide';
export type WebTaskCounts=Readonly<{pending:number;running:number;succeeded:number;other:number;total:number}>;
export type Lookup=ChatTopic|'channels'|'dingtalk'|'feishu'|'slack'|'telegram'|'hello'|'succeeded'|'running'|'pending'|'decision'|'stop'|'unknown'|'unanswered';

/**
 * Self-contained for the browser bundle. Only match complete, short questions.
 * A mention of "approval" or "progress" inside a goal is not a local command.
 * Explicit help and unknown slash commands always stay local, even when long.
 */
export function rundoLookup(text:string,previous?:ChatTopic):Lookup|undefined{
  const clean=text.trim();
  if(/^\/inbox$/i.test(clean))return 'channels';
  const help=/^\/help(?:\s|$)/i.test(clean);
  if(/^\/status$/i.test(clean))return 'status';
  if(!help&&clean.startsWith('/')&&!/^\/[^\s/]+\/\S/.test(clean))return 'unknown';
  const raw=help?clean.slice(5).trim():clean;
  const fallback=help?'unanswered':undefined;
  if(!raw)return 'guide';
  if(raw.length>48||/[\r\n\u2028\u2029]/.test(raw))return fallback;
  const q=raw.toLowerCase().replace(/[ \t　]/g,'').replace(/[。！？!?]+$/u,'');
  if(/^(?:你好|嗨|hello|hi|在吗|在不在|早上好|晚上好)$/.test(q))return 'hello';
  if(/^(?:查看|看看|查询|打开)?(?:钉钉|dingtalk|飞书|feishu|slack|telegram|其他渠道|其他消息|渠道|im)(?:里|上|的|有)?(?:还有|有哪些|有没有|多少|几个|什么|哪些|有多少|有几个)?(?:条|个)?(?:待处理|待审批|待我处理|待办|运行中|进行中)?(?:的)?(?:任务|消息|进度|状态|待办|要处理|要审批)(?:吗|如何|怎么样)?$/.test(q))
    return /钉钉|dingtalk/.test(q)?'dingtalk':/飞书|feishu/.test(q)?'feishu':
      q.includes('telegram')?'telegram':q.includes('slack')?'slack':'channels';
  if(/^(?:现在|目前|还有|现在还有)?(?:有哪些|哪些|有什么)(?:任务|事)(?:在执行|还在跑|在跑|在进行|在运行|进行中)$/.test(q))return 'running';
  if(/^(?:现在|目前|还有)?(?:有哪些|哪些|有什么)(?:任务|事)(?:待审批|待我处理|需要我确认|等我批准|等我审批|需要我批准)$/.test(q))return 'pending';
  if(/^(?:help|用法|帮助|怎么用|如何开始|你能做什么|rundo(?:怎么用|能做什么)|怎么用rundo)$/.test(q))return 'guide';
  if(/^(?:批准|批准执行|拒绝|确认执行|approve|reject)$/.test(q))return 'decision';
  if(/^(?:取消|停止|请求取消|stop|cancel|(?:怎么|如何|请|帮我)?(?:取消|停止)(?:当前|后台)?任务)$/.test(q))return 'stop';
  if(/^(?:为什么|为何|怎么|如何)?(?:每次)?(?:发送)?(?:需要|要)?(?:审批|批准|确认执行|权限)(?:任务|执行|怎么用)?$/.test(q))return 'approval';
  if(/^(?:查看|查询|现在|最近|当前)?(?:后台)?(?:任务)?(?:状态|进度|进展)(?:如何|怎么样|怎样|是什么)?$/.test(q))return 'status';
  if(/^(?:现在|最近|当前)?(?:后台)?有?(?:几个|多少)(?:后台)?任务(?:在跑|正在运行|在运行|在执行|待审批|待批准)?$/.test(q))return 'status';
  if(previous==='status'){
    const match=/^(?:其中|那|这些|还有|它们)(?:还)?(?:有|已|已经)?(?:几个|多少)?(?:任务)?(在跑|在运行|做完|完成|成功|待审批|待批准)(?:了)?(?:几个|多少)?$/.exec(q);
    if(match)return match[1]!.startsWith('在')?'running':match[1]!.startsWith('待')?'pending':'succeeded';
  }
  return fallback;
}

/** Only a closed intent and counts reach this local renderer. No raw prompts,
 * transport, model, workspace access or authorization behavior. */
export function answerRundoLookup(kind:Lookup,counts:WebTaskCounts):{topic?:ChatTopic;answer:string}{
  if(kind==='hello')return {topic:'guide',answer:'我在。想让我做什么？有任务在跑也可以继续聊。'};
  if(['channels','dingtalk','slack','feishu','telegram'].includes(kind))return {topic:'status',answer:'可在「活动」里按来源查看任务。'};
  if(kind==='unknown')return {topic:'guide',answer:'未识别此命令。输入 /help 查看用法，或用 /status 核对任务进展。没有创建任务。'};
  if(kind==='unanswered')return {answer:'帮助里没有这个问题的答案。这条消息没有建任务。可以用 /status 查进展，或把问题带回输入框再发送。'};
  if(kind==='guide')return {topic:'guide',answer:'直接说出你想做的事。默认先核对任务内容，批准后执行。点「活动」跟进进展，输入 /status 可查看已载入的任务。点任务看概览和执行记录，换话题不会取消运行中的任务。'};
  if(kind==='decision')return {topic:'approval',answer:'这条消息不会授权或拒绝任务。请核对待处理项的执行对象和完整内容，再使用对应按钮。'};
  if(kind==='stop')return {topic:'guide',answer:'这条问答不会停止任务。请在「活动」打开对应任务，点「请求取消」，等待执行端确认。'};
  if(kind==='approval')return {topic:'approval',answer:'请求审批时，点击「批准执行」后启动。帮我审批会核对原文和执行目标，支持的 Codex 还能自动审查风险操作。完全审批会开放本次任务的本机访问权限，必须单独确认。附加资料、规则和追问都要另行核对。'};
  let answer='从当前载入的 Web 任务来看，';
  if(!counts.total)answer+='还没有任务记录。';
  else if(kind==='succeeded')answer+='其中已完成 '+counts.succeeded+' 项。这里统计的是执行进度，回复仍需核对。';
  else if(kind==='running')answer+='其中有 '+counts.running+' 项正在启动、执行或等待停止确认。';
  else if(kind==='pending')answer+='其中有 '+counts.pending+' 项尚未批准。';
  else answer+='共 '+counts.total+' 项：'+counts.pending+' 项待审批、'+counts.running+' 项在处理、'+counts.succeeded+' 项执行已完成、'+counts.other+' 项处于其他状态。';
  return {topic:'status',answer};
}
