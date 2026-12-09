import {ProtocolFixtureSources,type Inbound} from '../../protocol/preview.ts';
import {Conflict} from './index.ts';

export const mockGitHubSource=(event:Inbound)=>event.channel==='github'&&event.installation===ProtocolFixtureSources.github.installation;
const id=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export function requireMockGitHubStop(event:Inbound,taskId:string){
  if(!id.test(taskId)||event.text!=='/rundo-stop '+taskId)throw new Conflict('GitHub 模拟停止指令无效');
}
export function requireMockGitHubApproval(ttl:number){
  if(!Number.isSafeInteger(ttl)||ttl<1||ttl>900_000)throw new Conflict('GitHub 模拟审批期限无效');
}
export function requireMockGitHub(event:Inbound,delivery:string){
  if(!mockGitHubSource(event)||
    !/^github-71001:(41|42)$/.test(event.thread)||!/^comment-[1-9][0-9]{0,15}$/.test(event.messageId)||
    !id.test(delivery))
    throw new Conflict('GitHub 模拟接单范围无效');
}
