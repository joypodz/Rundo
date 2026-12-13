import type {Principal,AgentChoice} from '@rundo/protocol';
import {agentChoice,localAgentLabel} from '@rundo/protocol';
import type {LocalAgent,WorkspaceGrant,Authorization} from '@rundo/agent-drivers/node';
import {webAcpCatalog,type AcpOptionSource} from '../gateway/acp-options.ts';
import type {AgentReadinessProbe} from '../gateway/task-routes.ts';
import type {AcpEnrollment} from '@rundo/db';

export type RegisteredAgent=Readonly<{
  id:string;label:string;source:AcpOptionSource;check:AgentReadinessProbe;
  bind(who:Principal):Readonly<{configurationRevision:string;agent:LocalAgent;grant:WorkspaceGrant;current:Authorization}>|undefined;
}>;

/** An optional, bounded set of local ACP registrations. Inspecting metadata
 * cannot start a process. All model tickets stay in their issuing catalogue. */
export function createAgentDirectory(entries:readonly RegisteredAgent[]|undefined,owner:Principal,primary:AcpEnrollment|undefined,
  primaryLabel:string,clock:()=>number=Date.now){
  if(!entries?.length)return;
  const fail=()=>Error('本机 Agent 目录登记无效');
  if(!primary||entries.length>7)throw fail();
  const labels=new Set([primaryLabel.toLowerCase()]),ids=new Set<string>(),seen=new Set([primary.configurationRevision]);
  const slots=entries.map(entry=>{
    const source=entry.source;
    const {id,revision}=agentChoice.parse({id:entry.id,revision:source.configurationRevision});
    const label=localAgentLabel.parse(entry.label);
    if(ids.has(id)||seen.has(revision)||labels.has(label.toLowerCase())||source.workspace!==primary.workspace||
      label!==source.agentLabel)throw fail();
    ids.add(id);seen.add(revision);labels.add(label.toLowerCase());
    const catalog=webAcpCatalog(source,owner,source,'local-acp',clock);
    if(!catalog)throw fail();
    return Object.freeze({id,revision,label,catalog,current:source.current,check:entry.check,bind:entry.bind});
  });
  const allowed=(who:Principal)=>who.tenant===owner.tenant&&who.actor===owner.actor;
  return Object.freeze({
    profiles:slots.map(({id,label,revision,current})=>Object.freeze({id,label,revision,current:()=>current(owner)})),
    view(who:Principal){
      if(!allowed(who))return;
      return {primary:primaryLabel,items:slots.map(({id,label,revision,current,catalog})=>({id,label,revision,available:current(who),
        ...(catalog.codex?{codex:true}:{})}))};
    },
    resolve(who:Principal,choice:AgentChoice){
      if(!allowed(who))return;
      return slots.find(s=>s.id===choice.id&&s.revision===choice.revision&&s.current(who));
    },
    close(){for(const s of slots)s.catalog.close();}
  });
}
export type AgentDirectory=NonNullable<ReturnType<typeof createAgentDirectory>>;
