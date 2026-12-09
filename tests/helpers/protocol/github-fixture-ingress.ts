import {createHmac,timingSafeEqual} from 'node:crypto';
import {z} from '../server/dependencies.ts';
import {ExternalScope,Inbound,Principal} from '../../../packages/protocol/src/channel/ingress.ts';

const PositiveId=z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const Sender=z.object({id:PositiveId,login:z.string().min(1).max(60),type:z.string().min(1).max(24)});
const CommentCreated=z.object({
  action:z.literal('created'),
  repository:z.object({id:PositiveId,full_name:z.string().min(3).max(128),private:z.literal(true)}),
  installation:z.object({id:PositiveId}),
  sender:Sender,
  issue:z.object({id:PositiveId,number:PositiveId,state:z.string(),pull_request:z.unknown().optional()}),
  comment:z.object({id:PositiveId,body:z.string().max(4096),user:Sender}),
});
const eventType=z.object({action:z.string().min(1).max(50)});
const fakeOperator={id:72001,login:'rundo-fixture-operator'};
const fakeIssues=new Map([[41,74041],[42,74042]]);
const deliveryId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Result={kind:'invalid'}|{kind:'ignored'}|{kind:'unauthenticated'}|
  {kind:'accepted';scope:ExternalScope;actor:Principal;event:Inbound;delivery:string;stopTaskId?:string};

/** Local test adapter only. A real installation or account will never match these fixtures. */
export function mockGitHubIngress(owner:Principal,scopeValue:ExternalScope,secret:string){
  const actor=Principal.parse(owner),scope=ExternalScope.parse(scopeValue);
  if(scope.channel!=='github'||scope.installation!=='github-fixture'||scope.tenant!==actor.tenant||
    !/^[0-9a-f]{64}$/.test(secret))throw Error('GitHub 模拟入站配置无效');
  const key=Buffer.from(secret,'utf8');
  return (raw:Uint8Array,event:string,delivery:string,signature:string):Result=>{
    if(!raw.byteLength||raw.byteLength>65_536)return {kind:'invalid'};
    if(!/^sha256=[0-9a-f]{64}$/.test(signature))return {kind:'unauthenticated'};
    const hash=createHmac('sha256',key).update(raw).digest();
    if(!timingSafeEqual(hash,Buffer.from(signature.slice(7),'hex')))return {kind:'unauthenticated'};
    if(!deliveryId.test(delivery))return {kind:'invalid'};
    if(event!=='issue_comment')return {kind:'ignored'};
    let data:unknown;
    try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{return {kind:'invalid'};}
    const action=eventType.safeParse(data);
    if(!action.success)return {kind:'invalid'};
    if(action.data.action!=='created')return {kind:'ignored'};
    const envelope=CommentCreated.safeParse(data);
    if(!envelope.success)return {kind:'invalid'};
    const {repository,installation,issue,comment,sender}=envelope.data;
    const senderMatches=(candidate:z.infer<typeof Sender>)=>candidate.id===fakeOperator.id&&
      candidate.login===fakeOperator.login&&candidate.type==='User';
    if(repository.id!==71001||repository.full_name!=='rundo-fixture/example-repo'||installation.id!==73001||
      !senderMatches(sender)||!senderMatches(comment.user)||fakeIssues.get(issue.number)!==issue.id||
      issue.state!=='open'||issue.pull_request!==undefined)return {kind:'ignored'};
    let stopTaskId:string|undefined,text:string|undefined;
    if(/^\/rundo-stop(?:\s|$)/.test(comment.body)){
      const command=/^\/rundo-stop[ \t]+([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.exec(comment.body);
      if(!command?.[1]||command[0]!==comment.body)return {kind:'invalid'};
      stopTaskId=command[1];
      text='/rundo-stop '+stopTaskId;
    }else{
      text=/^\/rundo[ \t]+([^\r\n]+)$/.exec(comment.body)?.[1]?.trim();
      if(!text||text.startsWith('/'))return {kind:'ignored'};
    }
    // The comment identity is authenticated by the body HMAC. The delivery header is not.
    const inbound=Inbound.safeParse({channel:'github',installation:scope.installation,
      thread:'github-'+repository.id+':'+issue.number,messageId:'comment-'+comment.id,text});
    return inbound.success?{kind:'accepted',scope,actor,event:inbound.data,delivery,...(stopTaskId?{stopTaskId}:{})}:{kind:'invalid'};
  };
}
