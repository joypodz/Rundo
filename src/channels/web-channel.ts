import { routeKey, type Incoming, type Route, type Task } from '../core/contracts.ts';
import { APPROVAL_TTL_MS, type Store } from '../storage/sqlite-store.ts';
import { isScenario, mockName, scenarioFor } from '../config/demo-scenarios.ts';

export const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const route=(session:string):Route=>({channel:'web-preview',account:'demo',conversation:session,thread:'main',sender:'owner'});
export function toWebTask(t:Task){
  return {id:t.id,prompt:t.prompt,state:t.state,scenario:scenarioFor(t.executor),retryOf:t.retry_of,cancelRequested:!!t.cancel_requested,
    approvalDeadline:t.state==='waiting_approval'?t.created_at+APPROVAL_TTL_MS:null,
    result:t.result?JSON.parse(t.result):null,error:t.error};
}
export class WebChannel {
  readonly store:Store;
  constructor(store:Store){this.store=store;}
  receive(session:string,value:unknown) {
    const v=value as {text?:unknown;eventId?:unknown;scenario?:unknown};
    if(!v || typeof v.text!=='string' || !v.text.trim() || v.text.length>500 || typeof v.eventId!=='string' || !uuid.test(v.eventId)) {
      throw new Error('请填写 1–500 字的演示任务');
    }
    const selected=v.scenario===undefined?'success':v.scenario;
    if(!isScenario(selected))throw new Error('只支持验收台的模拟场景');
    const incoming:Incoming={route:route(session),messageId:v.eventId,text:v.text.trim()};
    return this.store.submit(incoming,mockName(selected),10,null,selected==='approval');
  }
  retry(session:string,id:string,value:unknown){
    const v=value as {eventId?:unknown};
    if(!v || typeof v.eventId!=='string' || !uuid.test(v.eventId)) throw new Error('重试需要有效消息 ID');
    const r=route(session), source=this.store.get(id);
    if(!source || source.route!==routeKey(r) || !scenarioFor(source.executor))return undefined;
    return this.store.submit({route:r,messageId:v.eventId,text:source.prompt},mockName('success'),10,id);
  }
  approval(session:string,id:string,value:unknown){
    const decision=(value as {decision?:unknown}|null)?.decision;
    if(decision!=='approve' && decision!=='reject')throw new Error('审批决定无效');
    const source=this.store.get(id);
    if(!source || source.route!==routeKey(route(session)) || source.executor!==mockName('approval'))return undefined;
    return this.store.decideApproval(id,source.route,decision);
  }
  followups(session:string,id:string){
    return this.store.followups(id,routeKey(route(session)));
  }
  addFollowup(session:string,id:string,value:unknown){
    const v=value as {text?:unknown;eventId?:unknown}|null;
    if(!v || typeof v.text!=='string' || !v.text.trim() || v.text.length>500 || typeof v.eventId!=='string' || !uuid.test(v.eventId)){
      throw new Error('请填写 1–500 字的跟进内容');
    }
    const task=this.store.get(id);
    if(!task || task.route!==routeKey(route(session)) || !scenarioFor(task.executor))return undefined;
    return this.store.addFollowup(id,task.route,v.eventId,v.text.trim());
  }
  timeline(session:string,id:string){
    const task=this.store.get(id);
    if(!task || task.route!==routeKey(route(session)))return undefined;
    return this.store.db.prepare('SELECT state,kind,occurred_at AS occurredAt FROM task_events WHERE task_id=? ORDER BY id').all(id);
  }
  tasks(session:string){
    const rows=this.store.db.prepare('SELECT * FROM tasks WHERE route=? ORDER BY created_at DESC,rowid DESC LIMIT 30').all(routeKey(route(session)));
    return (rows as unknown as Task[]).map(toWebTask);
  }
  deliveries(session:string){
    return this.store.db.prepare('SELECT id,text FROM outbox WHERE route=? ORDER BY created_at DESC,rowid DESC LIMIT 30').all(routeKey(route(session))).reverse();
  }
  cancel(session:string,id:string){return this.store.cancel(id,routeKey(route(session)));}
}
