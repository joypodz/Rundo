import {ProtocolFixtureSources,type Inbound} from '@rundo/protocol';
import {Conflict} from './index.ts';

export function requireMockGitHub(event:Inbound,delivery:string,approvalTtlMs:number){
  if(event.channel!=='github'||event.installation!==ProtocolFixtureSources.github.installation||
    !/^github-71001:(41|42)$/.test(event.thread)||!/^comment-[1-9][0-9]{0,15}$/.test(event.messageId)||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(delivery)||
    !Number.isSafeInteger(approvalTtlMs)||approvalTtlMs<1||approvalTtlMs>900_000)
    throw new Conflict('GitHub 模拟接单范围无效');
}
