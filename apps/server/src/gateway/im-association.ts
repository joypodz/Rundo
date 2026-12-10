import {chooseImAssociation,imAssociationLabel} from '@rundo/core';
import type {Task} from '@rundo/db';
import type {Inbound,Principal} from '@rundo/protocol';
import {z} from 'zod';
import type {RuntimeChannelRegistration} from './channel-intake.ts';

export const ImAssociationWorkspace=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/).refine(v=>v!=='default');
const receipt=z.object({duplicate:z.literal(false),task:z.object({id:z.uuid(),tenant:z.string(),actor:z.string(),
  channel:z.enum(['slack','feishu']),installation:z.string(),thread:z.string(),driverId:z.string(),state:z.literal('queued')})});
const ttl=600_000,capacity=64;
type Entry={id:string;channel:'slack'|'feishu';thread:string;expires:number;label:NonNullable<ReturnType<typeof imAssociationLabel>>};
type Lookup=(who:Principal,id:string)=>Task|undefined|Promise<Task|undefined>;
export type ObserveSignedRoot=(who:Principal,event:Inbound,receipt:unknown)=>void;

export function createImAssociation(reg:RuntimeChannelRegistration,workspace:string|undefined,who:Principal,driver:string,clock=Date.now){
  const {slack,feishu}=reg;
  if(!slack||!feishu||!ImAssociationWorkspace.safeParse(workspace).success||
    slack.associationWorkspace!==workspace||feishu.associationWorkspace!==workspace)return;
  const owner={...who},sources={slack:'slack-live-'+slack.team+'-'+slack.app,feishu:'feishu-live-'+feishu.installation};
  const rooms={slack:slack.channel+':',feishu:feishu.chat+':'};
  const entries=new Map<string,Entry>();let unavailableUntil=0,watermark=0;
  const sameOwner=(who:Principal)=>who.tenant===owner.tenant&&who.actor===owner.actor;
  function sweep(){
    const now=watermark=Math.max(watermark,clock());
    for(const [id,item] of entries)if(item.expires<=now)entries.delete(id);
    return now;
  }
  const observe:ObserveSignedRoot=(who,event,result)=>{
    const now=sweep(),r=receipt.safeParse(result);
    if(now<unavailableUntil||!sameOwner(who)||!r.success)return;
    const t=r.data.task,ch=t.channel,label=imAssociationLabel(event.text);
    if(!label||t.tenant!==owner.tenant||t.actor!==owner.actor||t.driverId!==driver||event.channel!==ch||
      event.installation!==sources[ch]||t.installation!==event.installation||t.thread!==event.thread||
      !event.thread.startsWith(rooms[ch])||entries.has(t.id))return;
    // Never pick a winner by evicting a potential runner-up. Quarantine the entire window.
    if(entries.size>=capacity){entries.clear();unavailableUntil=now+ttl;return;}
    entries.set(t.id,{id:t.id,channel:ch,thread:t.thread,expires:now+ttl,label});
  };
  return {
    observe,
    async preview(who:Principal,id:string,get:Lookup){
      const now=sweep(),source=entries.get(id);
      if(!sameOwner(who)||!source||now<unavailableUntil)return null;
      const current=(e:Entry,t:Task|undefined)=>t&&t.id===e.id&&t.tenant===owner.tenant&&t.actor===owner.actor&&
        t.driverId===driver&&t.channel===e.channel&&t.installation===sources[e.channel]&&t.thread===e.thread&&!t.cancelPending&&
        (t.state==='queued'&&t.approval?.state==='pending'&&t.approval.expiresAt>now||t.state==='running'||t.state==='submitting');
      if(!current(source,await get(who,source.id)))return null;
      const grouped=[...entries.values()].filter(e=>e.channel!==source.channel&&e.label.work===source.label.work&&
        e.label.intent===source.label.intent);
      const eligible:Entry[]=[];
      for(const item of grouped)if(current(item,await get(who,item.id)))eligible.push(item);
      const best=chooseImAssociation(source.label,eligible);
      // Bounded, process-local snapshot only. Do not serve if another observation or expiry
      // could have changed the winning margin while the task state reads were outstanding.
      if(!best||sweep()<unavailableUntil||!entries.has(id)||!entries.has(best.id)||
        [...entries.values()].some(e=>e.channel!==source.channel&&e.label.work===source.label.work&&
          e.label.intent===source.label.intent&&!grouped.includes(e)))return null;
      return {taskId:best.id,channel:best.channel};
    },
  };
}
