import {ImAssociationWorkspace,type ObserveSignedRoot} from './im-association.ts';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';
import {RuntimeStatusCardUrl} from './status-card-url.ts';
import {slackIngress,type SlackPrivateRuleRoot} from '@rundo/channels/slack-ingress';
import {slackApprovalHandler} from './slack-approval.ts';
import type {Inbound,Principal} from '@rundo/protocol';

const id=z.string().regex(/^[A-Z0-9]{2,32}$/);
export const RuntimeSlackRegistration=z.strictObject({
  team:id,app:id,user:id,bot:id,channel:id,signingSecret:z.string().regex(/^[A-Za-z0-9]{16,128}$/),
  autoReply:z.literal('status').optional(),associationWorkspace:ImAssociationWorkspace.optional(),directApproval:z.boolean().optional(),intakeReceipt:z.boolean().optional(),statusCardUrl:RuntimeStatusCardUrl.optional(),statusToken:z.string().regex(/^xoxb-[a-zA-Z0-9-]{16,200}$/).optional(),
}).refine(v=>!v.autoReply||v.statusToken,{message:'Slack 自动回传需要状态令牌'});
export type RuntimeSlackRegistration=z.infer<typeof RuntimeSlackRegistration>;

/** An explicitly registered installation may introduce tasks and, if enabled, receive signed owner approvals. */
export function runtimeSlackRoutes(input:RuntimeSlackRegistration,owner:Principal,
  receive:(owner:Principal,event:Inbound)=>unknown|Promise<unknown>,
  approval?:{ledger:Parameters<typeof slackApprovalHandler>[3];store:Parameters<typeof slackApprovalHandler>[4];clock?:()=>number},observe?:ObserveSignedRoot,receiveSignedRoot?:typeof receive,
  receivePrivateRuleRoot?:(owner:Principal,request:SlackPrivateRuleRoot)=>Promise<void>){
  const config=RuntimeSlackRegistration.parse(input),installation='slack-live-'+config.team+'-'+config.app;
  const parse=slackIngress({
    allowAssociationRoot:Boolean((observe||receiveSignedRoot)&&config.associationWorkspace),scope:{tenant:owner.tenant,channel:'slack',installation},signingSecret:config.signingSecret,
    teamId:config.team,appId:config.app,botUser:config.bot,
    findActor:who=>who===config.user?owner:undefined,acceptsChannel:channel=>channel===config.channel,
  });
  const app=new Hono(),route='/v1/runtime/channels/slack/events';
  app.use(route,bodyLimit({maxSize:65_536,onError:c=>c.json({error:'请求过大'},413)}));
  app.post(route,async c=>{
    c.header('Cache-Control','no-store');c.header('X-Content-Type-Options','nosniff');
    const signed=parse(new Uint8Array(await c.req.raw.arrayBuffer()),
      c.req.header('x-slack-request-timestamp')??'',c.req.header('x-slack-signature')??'');
    if(signed.kind==='unauthenticated')return c.json({error:'未授权'},401);
    if(signed.kind==='invalid')return c.json({error:'事件格式无效'},400);
    if(signed.kind==='challenge')return c.text(signed.challenge);
    if(signed.kind==='private-rule-root'){
      // No processor by default. A configured private delivery must commit or fail;
      // neither an absent processor nor an uncertain receipt authorizes an ordinary task.
      if(receivePrivateRuleRoot)try{await receivePrivateRuleRoot(signed.actor,signed.request);}
        catch{return c.json({error:'事件未确认'},503);}
      return c.text('ok');
    }
    if(signed.kind==='accepted'){
      // Acknowledge only after durable, idempotent intake. The worker still requires an owner approval.
      try{
        const receipt=await (signed.associationRoot&&receiveSignedRoot?receiveSignedRoot:receive)(signed.actor,signed.event);
        if(signed.associationRoot)observe?.(signed.actor,signed.event,receipt);
      }catch{return c.json({error:'事件未确认'},503);}
    }
    return c.text('ok');
  });
  if(config.directApproval&&config.statusToken&&config.statusCardUrl&&approval){
    const callback='/v1/runtime/channels/slack/actions';
    const decide=slackApprovalHandler(config,installation,owner,approval.ledger,approval.store,approval.clock);
    app.use(callback,bodyLimit({maxSize:65_536,onError:c=>c.text('',413)}));
    app.post(callback,async c=>{
      c.header('Cache-Control','no-store');
      if(c.req.header('content-type')?.split(';')[0]?.trim()!=='application/x-www-form-urlencoded')return c.text('',415);
      try{
        const result=await decide(new Uint8Array(await c.req.raw.arrayBuffer()),c.req.header('x-slack-request-timestamp')??'',
          c.req.header('x-slack-signature')??'');
        return c.text('',result);
      }catch{return c.text('',503);}
    });
  }
  return Object.freeze({app,installation});
}
