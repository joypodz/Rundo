/** Only the authenticated source can supply audience and destination. A UI
 * selection, the last active chat and the agent's text never participate. */
export const originChannels=['slack','feishu','telegram','dingtalk'] as const;
export type OriginChannel=(typeof originChannels)[number];
export type Audience='direct'|'group';
export type ReplyMode='manual'|'status'|'answer';
export type OriginRoute=Readonly<{binding:string;audience:Audience;mode:ReplyMode}>;

export function originReplyMode(channel:OriginChannel,audience:Audience,requested?:'status'|'answer'):ReplyMode{
  if(!requested)return 'manual';
  return requested==='answer'&&channel!=='slack'&&audience==='direct'?'answer':'status';
}

type Frame=Readonly<{seq:number;messageId:string;text:string}>;
/** Only the last complete, contiguous visible assistant message is eligible.
 * Never substitute a progress note, provider summary, tool event or a partial
 * excerpt when a reliable, single-message delivery cannot be made. */
export type ReplyEvidence=Readonly<{
  approved:boolean;state:string;verified:boolean;complete:boolean;singleTurn:boolean;frames:readonly Frame[];
}>;
export function privateReplyText(route:OriginRoute,facts:ReplyEvidence):string|undefined{
  if(route.audience!=='direct'||route.mode!=='answer'||!facts.approved||facts.state!=='succeeded'||
    !facts.verified||!facts.complete||!facts.singleTurn||!facts.frames.length||facts.frames.length>128)return;
  const id=facts.frames.at(-1)?.messageId;
  if(!id)return;
  let text='',started=false;
  for(const [index,frame] of facts.frames.entries()){
    if(frame.seq!==index+1||!frame.messageId||!frame.text||!frame.text.isWellFormed())return;
    if(frame.messageId!==id){if(started)return;continue;}
    started=true;text+=frame.text;
    if(text.length>1800)return;
  }
  // Leave enough room for the channel's fixed status, task reference and
  // UTF-8 encoding. Long or potentially sensitive material stays in Rundo.
  if(!text.trim()||new TextEncoder().encode(text).length>1800||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(text)||
    /-----BEGIN [\w ]*PRIVATE KEY-----|(?:bearer|basic)\s+\S+|(?:api[_-]?key|password|passwd|secret|token|authorization|cookie)\s*[:=]|(?:sk-|xox[baprs]-|gh[pousr]_|rundo-owner-)[a-z\d_-]{8,}|<\/?(?:think|thinking|tool_call|tool_result)\b/i.test(text))return;
  return text;
}

/** Reserve serially per channel, then permit up to two independent HTTP
 * submissions. A slow reply cannot hold the next task or another provider.
 * Notifications coalesce to a bounded pass. Reservations outlive this queue. */
type Submit=()=>Promise<void>;
type Claim=(channel:OriginChannel,open:()=>boolean)=>Promise<Submit|undefined>;
export function originReplyQueue(channels:readonly OriginChannel[],claim:Claim){
  let closed=false;
  const open=()=>!closed;
  const lanes=channels.map(channel=>{
    const active=new Set<Promise<void>>();
    let reading:Promise<void>|undefined,remaining=0;
    function advance(){
      if(closed||reading||active.size>=2||!remaining)return;
      remaining--;
      reading=Promise.resolve().then(()=>open()?claim(channel,open):undefined).then(submit=>{
        if(!submit){
          if(remaining<8)remaining=0; // A concurrent kick restores the full pass.
          return;
        }
        const task=Promise.resolve().then(submit).catch(()=>{/* A reservation fences any retry. */})
          .finally(()=>{active.delete(task);advance();});
        active.add(task);
      }).catch(()=>{remaining=0;}).finally(()=>{reading=undefined;advance();});
    }
    return {channel,kick(){remaining=8;advance();},async drain(){
      while(reading||active.size)await Promise.all([reading,...active]);
    }};
  });
  const drain=()=>Promise.all(lanes.map(lane=>lane.drain()));
  return {
    kick(channel?:OriginChannel){for(const lane of lanes)if(!channel||channel===lane.channel)lane.kick();},
    drain,close(){closed=true;return drain();},
  };
}

export type QuickQuestion='status'|'help'|'decision'|'hello';
/** Whole-message intents only. A request that mentions status or approval
 * inside another task must retain its original meaning and approval gate. */
export function quickQuestion(text:string):QuickQuestion|undefined{
  const input=text.trim();
  if(input.length>64||/[\r\n\u2028\u2029]/.test(input))return;
  if(/^\/status$/i.test(input))return 'status';
  if(/^\/help$/i.test(input))return 'help';
  if(/^\/(?:stop|approve|reject|cancel|confirm)(?:\s|$)/i.test(input))return 'decision';
  const q=input.toLowerCase().replace(/[ \t　]/g,'').replace(/[。！？!?]+$/u,'');
  if(/^(?:你好|嗨|在吗|在不在|hello|hi)$/.test(q))return 'hello';
  if(/^(?:帮助|怎么用|用法|你能做什么|help)$/.test(q))return 'help';
  if(/^(?:取消|停止|批准|批准执行|确认执行|拒绝|stop|cancel|approve|reject)$/.test(q))return 'decision';
  if(/^(?:查看|查询|现在|当前)?(?:后台)?(?:任务)?(?:进度|状态|进展)(?:如何|怎么样|怎样|是什么)?$/.test(q)||
    /^(?:现在|当前)?有?(?:几个|多少)(?:后台)?任务(?:在跑|在运行|待审批|待批准)?$/.test(q))return 'status';
}

export function answerQuickQuestion(kind:QuickQuestion,pending:number,running:number){
  switch(kind){
    case 'status': {
      const parts=[pending&&pending+' 项待批准',running&&running+' 项在处理'].filter(Boolean);
      return parts.length?'当前会话有 '+parts.join('，')+'。':'当前会话没有待批准或进行中的任务。';
    }
    case 'hello': return '我在。把任务发给我，或输入 /status 查看这里的进度。';
    case 'decision': return '请打开 Rundo 的「活动」，选中具体任务再操作。没有更改任何任务。';
    case 'help': return '直接说出要做的事，在 Rundo 的「活动」里核对并批准。完成后我会回复这里。输入 /status 查进度。';
  }
}
