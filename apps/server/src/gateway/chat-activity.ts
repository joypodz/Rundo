import {createHash} from 'node:crypto';
import {originChannels,type OriginChannel} from '@rundo/core';
import type {Task} from '@rundo/db';
import type {ActivityCursor,ActivityLane} from '@rundo/db/runtime-web';
import type {Principal} from '@rundo/protocol';
import type {Hono} from 'hono';
import {z} from 'zod';
import {waitForChatTail} from '../session/output-stream.ts';
import {localOwnerRequest} from './acp-options.ts';
import type {makeRuntimeTaskRoutes} from './task-routes.ts';

type Config=Parameters<typeof makeRuntimeTaskRoutes>[0];
const lanes=['attention','running','history'] as const;
const id=z.uuid(),hash=/^[a-f0-9]{64}$/;

/** A read projection for the owner. List reads use only the bounded indexes.
 * A single selection can request evidence, never the prompt, grant or output. */
export function mountChatActivity(app:Hono<{Variables:{actor:Principal}}>,config:Config,
  owned:(who:Principal,value:string,allowHandoff?:boolean)=>Promise<Task|undefined>){
  const {activity,origins,statusDelivery,readApprovals,operations,outputHints,externalSources}=config;
  async function webPage(who:Principal,lane:ActivityLane,cursor?:ActivityCursor,titles=false){
    const {items,next}=await activity!(who,lane,cursor,titles);
    const active=operations?.activeIds();
    return {items:items.map(item=>item.attention==='read'&&active?.includes(item.id)?
      {...item,attention:'operation' as const}:item),...(next?{after:[next.lane,next.expires,next.id].join('.') }:{})};
  }
  async function channelPage(lane:ActivityLane,cursor?:{created:number;id:string},source?:OriginChannel){
    const page=await origins!.page(lane,cursor,source,Boolean(statusDelivery));
    const pending=operations?.activeIds();
    return {...page,items:page.items.map(item=>{
      const running=item.state==='running'&&!item.cancellationRequested;
      const operationPending=running&&pending?.includes(item.id),readPending=running&&readApprovals?.view(item.id);
      return {...item,lane,...(operationPending?{operationPending:true,attention:'operation' as const}:
        readPending?{readPending:true,attention:'read' as const}:{})};
    })};
  }
  if(activity)app.get('/v1/runtime/tasks/activity',async c=>{
    const lane=c.req.query('lane'),who=c.get('actor');
    if(!localOwnerRequest(c.req.raw))return c.json({error:'无效的本机活动查询'},400);
    const input=c.req.query('after'),titles=c.req.query('titles');
    if(titles!==undefined&&titles!=='1')return c.json({error:'无效的标题选项'},400);
    if(lane==='overview'){
      const source=c.req.query('source')??'all';
      const channel=z.enum(originChannels).safeParse(source);
      const web=source==='all'||source==='web';
      const im=source!=='web'&&origins?.owns(who)&&!config.receiptFault?.();
      if(input!==undefined||!web&&(!im||source!=='im'&&(!channel.success||!externalSources?.[channel.data]))||
        !web&&titles!==undefined)return c.json({error:'无效的活动来源'},400);
      // One request on the chat connection. Independent pages retain their own
      // cursors when the user opens a lane. Never read a task per list item.
      const pages=await Promise.all(lanes.map(async lane=>{
        const [local,other]=await Promise.all([
          web?webPage(who,lane,undefined,titles==='1'):undefined,
          im?channelPage(lane,undefined,channel.data):undefined,
        ]);
        const items=[...local?.items??[],...other?.items??[]];
        items.sort((a,b)=>(b.createdAt??0)-(a.createdAt??0)||b.id.localeCompare(a.id));
        return {lane,items,more:Boolean(local?.after||other?.after)};
      }));
      // A waiting decision wins over a parallel read of the same task in a
      // different lane. A delivery exception is also kept in the full history.
      const seen=new Set<string>();
      return c.json({groups:pages.map(({lane,items,more})=>{
        const distinct=items.filter(item=>{
          if(seen.has(item.id))return false;
          seen.add(item.id);return true;
        });
        const limit=lane==='attention'?6:4;
        return {lane,items:distinct.slice(0,limit),more:more||distinct.length>limit};
      })});
    }
    const choice=z.enum(lanes).safeParse(lane);
    if(!choice.success)return c.json({error:'无效的本机活动查询'},400);
    let cursor:ActivityCursor|undefined;
    if(input!==undefined){
      const [index,expires,key,...others]=input.split('.');
      const parsed=z.strictObject({lane:z.coerce.number().int().min(0).max(3),
        expires:z.coerce.number().int().nonnegative().safe(),id}).safeParse({lane:index,expires,id:key});
      if(others.length||!parsed.success)return c.json({error:'无效的活动游标'},400);
      cursor=parsed.data;
    }
    return c.json(await webPage(who,choice.data,cursor,titles==='1'));
  });
  let originReaders=0;
  if(origins)app.get('/v1/runtime/tasks/origins',async c=>{
    const req=c.req.raw,who=c.get('actor');
    if(!localOwnerRequest(req)||!origins.owns(who))return c.json({error:'仅允许本机所有者读取'},403);
    const input=c.req.query('after'),lane=c.req.query('lane'),since=c.req.query('since');
    const source=z.enum(originChannels).optional().safeParse(c.req.query('source'));
    if(!source.success||source.data&&(!lane||!externalSources?.[source.data]))return c.json({error:'渠道不可用'},400);
    if(lane!==undefined){
      const choice=z.enum(lanes).safeParse(lane);
      if(!choice.success||since!==undefined)return c.json({error:'无效的活动筛选'},400);
      const [at,key,...rest]=input?.split('.')??[],created=Number(at);
      if(input!==undefined&&(!Number.isSafeInteger(created)||created<0||!at||!id.safeParse(key).success||rest.length))
        return c.json({error:'无效的活动游标'},400);
      return c.json(await channelPage(choice.data,key?{created,id:key}:undefined,source.data));
    }
    if(input!==undefined||since!==undefined&&!hash.test(since))return c.json({error:'无效的活动请求'},400);
    const summary=async()=>{
      const data={counts:await origins.summary(undefined,Boolean(statusDelivery)),sources:Object.keys(externalSources??{}),
        ...(config.dingTalkConnected?{dingTalkConnected:config.dingTalkConnected()}:{})};
      return {...data,version:createHash('sha256').update(JSON.stringify(data)).digest('hex')};
    };
    if(!since||!outputHints)return c.json(await summary());
    if(originReaders>=4)return c.json({error:'活动订阅已达上限'},429);
    originReaders++;
    try{
      const data=await waitForChatTail(outputHints,['origins'],req.signal,summary,view=>view.version===since,8000);
      const current=await config.authenticate(req);
      if(!current||!origins.owns(current))return c.json({error:'未授权'},401);
      return c.json(data);
    }finally{originReaders--;}
  });

  if(origins&&statusDelivery)app.post('/v1/runtime/tasks/:id/delivery-reminder',async c=>{
    const who=c.get('actor');
    if(!localOwnerRequest(c.req.raw,true)||!origins.owns(who)||config.receiptFault?.())return c.json({error:'仅允许本机所有者整理提醒'},403);
    const choice=z.strictObject({source:z.enum(originChannels),audience:z.enum(['group','direct']),hidden:z.boolean()})
      .safeParse(await c.req.json().catch(()=>null));
    if(!choice.success)return c.json({error:'无效的提醒选项'},400);
    const {source,audience,hidden}=choice.data,task=await owned(who,c.req.param('id'));
    if(!task||task.channel!==source||!statusDelivery.sender.stillBound(task))return c.json({error:'原会话不可用'},404);
    if(!await origins.hideReminder(task.id,source,audience,hidden))return c.json({error:'回执已变更，请刷新'},409);
    outputHints?.publish('origins');
    return c.json({hidden});
  });

  app.get('/v1/runtime/tasks/:id/overview',async c=>{
    const who=c.get('actor'),view=c.req.query('view');
    if(!localOwnerRequest(c.req.raw)||view!==undefined&&view!=='origin')return c.json({error:'无效的任务查看请求'},403);
    const task=await owned(who,c.req.param('id'),true);
    if(!task||(view==='origin')!==(task.channel!=='web'))return c.json({error:'任务不存在'},404);
    const origin=view==='origin'&&origins?.owns(who)?await origins.detail(task.id):undefined;
    if(view==='origin'&&(!origin||origin.source!==task.channel))return c.json({error:'原会话不可用'},404);
    const {id,state,driverId,externalId,approval}=task;
    const terminal=state==='succeeded'||state==='failed'||state==='cancelled';
    const active=state==='running'&&!task.cancelPending;
    const operation=active&&operations?.activeIds().includes(id),read=active&&readApprovals?.view(id);
    const handoff=driverId!==config.driverId;
    const phase=!origin&&!terminal&&driverId==='local-acp'?config.localPhase?.(who,id,externalId):undefined;
    const pending=state==='queued'&&approval?.state==='approved'&&config.plans?.plan(who,id)?.state==='pending';
    const attention=state==='queued'&&approval?.state==='pending'?'task':pending?'plan':operation?'operation':read?'read':
      active&&!origin&&config.followups?.pendingIds(who,[id]).has(id)?'followup':null;
    const reviewExpired=approval?.state==='pending'&&approval.expiresAt<=(config.clock??Date.now)();
    const evidence=terminal&&!origin&&config.artifacts;
    const [delivery,incomplete,files,changes,tree,successor,timeline]=await Promise.all([
      origin&&terminal&&statusDelivery?.sender.stillBound(task)?statusDelivery.store.view(who,id):undefined,
      terminal?config.outputIncomplete?.(who,id):undefined,
      evidence?evidence.store.list(who,id):undefined,
      evidence?evidence.store.acceptedDiffs(who,id):undefined,
      !origin&&config.orchestration?config.ledger.sessionTree(who,id):undefined,
      !origin&&!handoff?config.handoff?.store.handoffLink(who,id,config.handoff.driverId,'next'):undefined,
      !origin?config.timeline?.timeline(who,id):undefined,
    ]);
    const children=tree?.filter(n=>n.parentId===id);
    const artifacts=files?.map(({id,name,bytes})=>{
      const accepted=changes?.filter(change=>change.baseId===id).length;
      return {name,bytes,...(accepted?{accepted}:{})};
    });
    const time=(phase:string)=>timeline?.find(e=>e.kind==='task'&&e.state===phase)?.at;
    const createdAt=time('queued'),start=time('running'),end=terminal?time(state):undefined;
    const elapsedMs=start!==undefined&&end!==undefined&&end>=start?end-start:undefined;
    return c.json({task:{id,state,cancellationRequested:Boolean(task.cancelPending),attention,
      ...(createdAt!==undefined?{createdAt}:{}),...(elapsedMs!==undefined?{elapsedMs}:{}),
      approved:approval?.state==='approved',...(reviewExpired?{reviewExpired:true}:{}),...(phase?{phase}:{}),...(incomplete?{incomplete:true}:{}),
      ...(handoff?{handoff:true}:{}),...(successor?{successor:successor.id}:{}),
      ...(children?.length?{children:children.map(n=>({id:n.id,state:n.state}))}:{}),
      ...(artifacts?.length?{files:artifacts}:{}),
      ...(changes?.length?{acceptedDiffs:changes.length}:{})},
      ...(origin?{origin,delivery:delivery??null}:{})});
  });
}
