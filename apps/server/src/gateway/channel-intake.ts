import {RuntimeDingTalkRegistration,dingTalkStream,dingTalkInstallation} from './dingtalk.ts';
import type {Audience} from '@rundo/core';
import {ImAssociationWorkspace,type ObserveSignedRoot} from './im-association.ts';
import {createHash} from 'node:crypto';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';
import {RuntimeStatusCardUrl} from './status-card-url.ts';
import {feishuApproval} from './feishu-approval.ts';
import {feishuIngress} from '@rundo/channels/feishu-ingress';
import {telegramApproval} from './telegram-approval.ts';
import {telegramIngress} from '@rundo/channels/telegram-ingress';
import type {Inbound,Principal} from '@rundo/protocol';
import type {RuntimeExternalSources} from '@rundo/db';
import {runtimeSlackRoutes,type RuntimeSlackRegistration} from './slack.ts';

const autoReply=z.enum(['status','answer']).optional();
const remoteId=z.string().regex(/^[a-zA-Z0-9_-]{2,70}$/);
const secret=z.string().min(16).max(256).regex(/^[\x21-\x7e]+$/);
const installationId=z.string().regex(/^[a-zA-Z0-9_-]{2,48}$/);
const numericId=z.string().regex(/^-?[1-9][0-9]{0,15}$/).refine(value=>Number.isSafeInteger(Number(value)));
export const RuntimeFeishuRegistration=z.strictObject({
  autoReply,installation:installationId,app:remoteId,tenant:remoteId,user:remoteId,bot:remoteId,chat:remoteId,
  associationWorkspace:ImAssociationWorkspace.optional(),liveStatusCard:z.boolean().optional(),threadStop:z.boolean().optional(),threadFollowup:z.boolean().optional(),nativeThreadFollowup:z.boolean().optional(),reviewedTurnWorkspace:ImAssociationWorkspace.optional(),threadRollback:z.boolean().optional(),directApproval:z.boolean().optional(),intakeReceipt:z.boolean().optional(),encryptKey:secret,verificationToken:secret,statusCardUrl:RuntimeStatusCardUrl.optional(),statusToken:z.string().regex(/^[A-Za-z0-9._-]{16,250}$/).optional(),
}).refine(v=>!v.autoReply||v.statusToken&&!v.liveStatusCard,{message:'飞书自动回传需要状态令牌，不能与动态卡重复投递'})
  .refine(v=>!v.liveStatusCard||(v.intakeReceipt&&v.statusCardUrl&&v.statusToken),
    {message:'飞书动态状态卡需要先配置接单卡、工作台链接和状态令牌'})
  .refine(v=>!v.reviewedTurnWorkspace||v.nativeThreadFollowup,{message:'飞书补充发送需要已绑定的原生回复卡片'})
  .refine(v=>!v.nativeThreadFollowup||(v.threadFollowup&&v.liveStatusCard),
    {message:'飞书原生回复补充需要先开启线程补充和动态状态卡'});
export const RuntimeTelegramRegistration=z.strictObject({
  autoReply,installation:installationId,user:numericId.refine(id=>Number(id)>0),chat:numericId,
  topic:numericId.refine(id=>Number(id)>0).or(z.literal('0')).default('0'),
  directApproval:z.boolean().optional(),intakeReceipt:z.boolean().optional(),bot:z.string().regex(/^[A-Za-z0-9_]{5,32}$/),webhookSecret:z.string().regex(/^[A-Za-z0-9_-]{24,256}$/),
  statusCardUrl:RuntimeStatusCardUrl.optional(),statusToken:z.string().regex(/^[1-9][0-9]{5,18}:[A-Za-z0-9_-]{20,100}$/).optional(),
}).refine(v=>!v.autoReply||v.statusToken,{message:'Telegram 自动回传需要状态令牌'});
export type RuntimeChannelRegistration=Readonly<{
  dingtalk?:z.infer<typeof RuntimeDingTalkRegistration>;
  slack?:RuntimeSlackRegistration;
  feishu?:z.infer<typeof RuntimeFeishuRegistration>;
  telegram?:z.infer<typeof RuntimeTelegramRegistration>;
}>;
export type ThreadCommand=Readonly<{kind:'stop'|'rollback';id:string}|{kind:'followup';target:string|{parentCard:string};messageId:string;text:string}>;

export function feishuFollowupBinding(config:RuntimeChannelRegistration['feishu'],driverId:string,liveBinding?:string){
  if(config?.threadFollowup!==true)return;
  const {installation,app,tenant,user,bot,chat}=RuntimeFeishuRegistration.parse(config);
  // Deliberately exclude rotating secrets: the trusted identities (not the signing material) own the review.
  const registration=createHash('sha256').update(JSON.stringify([installation,app,tenant,user,bot,chat])).digest('hex');
  return {installation:'feishu-live-'+installation,chat,driverId,registration,nativeCardBinding:config.nativeThreadFollowup?liveBinding:undefined};
}
type Intake=(owner:Principal,event:Inbound,command?:ThreadCommand,audience?:Audience)=>unknown|Promise<unknown>;

export function acceptedRuntimeSource(task:{channel:string;installation:string},sources:RuntimeExternalSources={}){
  if(task.channel==='web')return task.installation==='runtime';
  if(task.channel==='dingtalk'||task.channel==='slack'||task.channel==='feishu'||task.channel==='telegram')return sources[task.channel]===task.installation;
  return false;
}

/** One optional, owner-mapped installation per channel. Ingress is not execution approval. */
export function runtimeChannelIntake(options:RuntimeChannelRegistration,owner:Principal,receive:Intake,directApprovals?:Parameters<typeof runtimeSlackRoutes>[3],observe?:ObserveSignedRoot,receiveSignedRoot?:Intake,receivePrivateRuleRoot?:Parameters<typeof runtimeSlackRoutes>[6]){
  const app=new Hono(),sources:RuntimeExternalSources={};
  const ding=options.dingtalk&&RuntimeDingTalkRegistration.parse(options.dingtalk);
  if(ding)sources.dingtalk=dingTalkInstallation(ding);
  const stream=ding&&dingTalkStream(ding,async event=>receive(owner,event,undefined,event.thread.startsWith('dm:')?'direct':'group'));
  if(options.slack){
    const slack=runtimeSlackRoutes(options.slack,owner,receive,directApprovals,observe,receiveSignedRoot,receivePrivateRuleRoot);
    sources.slack=slack.installation;app.route('/',slack.app);
  }
  if(options.feishu){
    const config=RuntimeFeishuRegistration.parse(options.feishu),installation='feishu-live-'+config.installation;
    sources.feishu=installation;
    const parse=feishuIngress({
      scope:{tenant:owner.tenant,channel:'feishu',installation},encryptKey:config.encryptKey,verificationToken:config.verificationToken,
      appId:config.app,tenantKey:config.tenant,botOpenId:config.bot,
      allowAssociationRoot:Boolean((observe||receiveSignedRoot)&&config.associationWorkspace),allowNativeFollowup:config.nativeThreadFollowup,allowThreadFollowup:config.threadFollowup,allowCardActions:Boolean(config.directApproval&&config.statusCardUrl&&config.statusToken&&directApprovals),
      findActor:id=>id===config.user?owner:undefined,acceptsChat:id=>id===config.chat,
    });
    const route='/v1/runtime/channels/feishu/events';
    app.use(route,bodyLimit({maxSize:65_536,onError:c=>c.json({error:'请求过大'},413)}));
    app.post(route,async c=>{
      c.header('Cache-Control','no-store');c.header('X-Content-Type-Options','nosniff');
      const event=parse(new Uint8Array(await c.req.raw.arrayBuffer()),c.req.header('x-lark-request-timestamp'),
        c.req.header('x-lark-request-nonce'),c.req.header('x-lark-signature'));
      if(event.kind==='unauthenticated')return c.json({error:'未授权'},401);
      if(event.kind==='invalid')return c.json({error:'事件格式无效'},400);
      if(event.kind==='challenge')return c.json({challenge:event.challenge});
      if(event.kind==='approval'&&directApprovals){
        const accepted=await feishuApproval(config,installation,directApprovals.ledger,directApprovals.store,event);
        return c.json({toast:{type:accepted?'success':'warning',content:accepted?'审批决定已记录':'审批未确认，请打开工作台核对。'}});
      }
      if(event.kind==='accepted')try{
        const text=event.event.text;
        if(/^\/follow(?:\s|$)/i.test(text)){
          // A signed, explicit supplement is private review material, never a new task or an execution grant.
          const match=/^\/follow[ \t]+(--here|[0-9a-f-]{36})[ \t]+([\s\S]+)$/i.exec(text);
          const id=z.uuid().safeParse(match?.[1]),body=match?.[2]?.trim();
          const target=id.success?id.data.toLowerCase():match?.[1]?.toLowerCase()==='--here'&&
            config.nativeThreadFollowup&&event.replyParentId?{parentCard:event.replyParentId}:undefined;
          if(config.threadFollowup&&event.replyMessageId&&target&&body&&Buffer.byteLength(body)<=3000)
            await receive(event.actor,event.event,{kind:'followup',target,messageId:event.replyMessageId,text:body});
        }else if(/^\/(?:stop|rollback)(?:\s|$)/i.test(text)){
          // Reserve the command even when disabled or malformed; it must never become an Agent prompt.
          const match=/^\/(stop|rollback)[ \t]+([0-9a-f-]{36})$/i.exec(text);
          const kind=match?.[1]?.toLowerCase(),id=z.uuid().safeParse(match?.[2]);
          if(id.success&&((kind==='stop'&&config.threadStop)||(kind==='rollback'&&config.threadRollback)))
            await receive(event.actor,event.event,{kind,id:id.data.toLowerCase()});
          // Use the same response for success and rejection; don't expose task existence through Feishu.
        }else{
          const receipt=await (event.associationRoot&&receiveSignedRoot?receiveSignedRoot:receive)(event.actor,event.event,undefined,event.direct?'direct':'group');
          if(event.associationRoot)observe?.(event.actor,event.event,receipt);
        }
      }catch{return c.json({error:'事件未确认'},503);}
      return c.json({ok:true});
    });
  }
  if(options.telegram){
    const config=RuntimeTelegramRegistration.parse(options.telegram),installation='telegram-live-'+config.installation;
    sources.telegram=installation;
    const parse=telegramIngress({
      scope:{tenant:owner.tenant,channel:'telegram',installation},webhookSecret:config.webhookSecret,botUsername:config.bot,
      findActor:id=>id===config.user?owner:undefined,
      acceptsChat:(chat,topic)=>chat===config.chat&&topic===config.topic,
    });
    const route='/v1/runtime/channels/telegram/events';
    app.use(route,bodyLimit({maxSize:65_536,onError:c=>c.json({error:'请求过大'},413)}));
    app.post(route,async c=>{
      c.header('Cache-Control','no-store');c.header('X-Content-Type-Options','nosniff');
      const raw=new Uint8Array(await c.req.raw.arrayBuffer());
      const event=parse(raw,c.req.header('x-telegram-bot-api-secret-token')??'');
      if(event.kind==='unauthenticated')return c.json({error:'未授权'},401);
      if(event.kind==='invalid')return c.json({error:'事件格式无效'},400);
      if(event.kind==='ignored'&&config.directApproval&&config.statusCardUrl&&config.statusToken&&directApprovals){
        const result=await telegramApproval(config,installation,owner,directApprovals.ledger,directApprovals.store,raw);
        if(result)return c.json(result.answer??{ok:false},result.status);
      }
      if(event.kind==='accepted')try{await receive(event.actor,event.event,undefined,event.direct?'direct':'group');}catch{return c.json({error:'事件未确认'},503);}
      return c.json({ok:true});
    });
  }
  return Object.freeze({app,sources:Object.freeze(sources),stream});
}
