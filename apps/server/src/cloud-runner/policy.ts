import {createHash,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {Principal} from '@rundo/protocol';

const ref=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
const digest=z.string().regex(/^[0-9a-f]{64}$/);
const epoch=z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const mode=z.enum(['readonly','interactive']);
const limits=z.strictObject({seconds:z.number().int().min(10).max(900),maxCredits:z.number().int().min(0).max(100_000)});
const intent=z.strictObject({
  principal:Principal,taskId:ref,agentId:ref,workspaceId:ref,templateId:ref,taskDigest:digest,
  cause:z.enum(['manual','schedule']),mode,limits,
});
const policy=z.strictObject({
  principal:Principal,revision:digest,agentId:ref,workspaceId:ref,templateId:ref,imageDigest:digest,
  allowInteractive:z.boolean(),limits,creditsPerSecond:z.number().int().min(0).max(1000),
});
const approval=z.strictObject({
  actionDigest:digest,decision:z.literal('approve'),validUntil:epoch,
});
export type HostedPlan=Readonly<{
  actionDigest:string;taskId:string;agentId:string;workspaceId:string;templateId:string;imageDigest:string;
  mode:z.infer<typeof mode>;seconds:number;reservedCredits:number;
  network:'none';credentials:'none';snapshot:'none';
}>;

const samePrincipal=(one:Principal,two:Principal)=>one.tenant===two.tenant&&one.actor===two.actor;
const deny=()=>new Error('托管执行计划未获得有效授权。');

/** Build an inert plan. A future provider must enforce this policy; this code allocates nothing. */
export function proposeHostedPlan(rawIntent:unknown,rawPolicy:unknown):HostedPlan{
  const r=intent.safeParse(rawIntent),p=policy.safeParse(rawPolicy);
  if(!r.success||!p.success)throw deny();
  const ask=r.data,grant=p.data;
  if(!samePrincipal(ask.principal,grant.principal)||ask.agentId!==grant.agentId||ask.workspaceId!==grant.workspaceId||
     ask.templateId!==grant.templateId||(ask.mode==='interactive'&&(ask.cause!=='manual'||!grant.allowInteractive)))
    throw deny();
  const {seconds,maxCredits}=ask.limits;
  const reservedCredits=seconds*grant.creditsPerSecond;
  if(seconds>grant.limits.seconds||maxCredits>grant.limits.maxCredits||reservedCredits>maxCredits)throw deny();
  // Ordered fields make the approval stable across serialization but invalid after any
  // change to principal, job content, limits, policy version, or pinned template image.
  const actionDigest=createHash('sha256').update(JSON.stringify([
    'rundo/hosted-launch/v1',ask.principal.tenant,ask.principal.actor,ask.taskId,ask.taskDigest,
    ask.agentId,ask.workspaceId,ask.templateId,grant.revision,grant.imageDigest,ask.cause,ask.mode,
    seconds,maxCredits,grant.creditsPerSecond,grant.limits.seconds,grant.limits.maxCredits,
    grant.allowInteractive,'network:none','credentials:none','snapshot:none',
  ])).digest('hex');
  return Object.freeze({actionDigest,taskId:ask.taskId,agentId:ask.agentId,workspaceId:ask.workspaceId,
    templateId:ask.templateId,imageDigest:grant.imageDigest,mode:ask.mode,seconds,reservedCredits,network:'none',credentials:'none',snapshot:'none'});
}

/** The caller must obtain the current policy and approval from trusted storage. */
export function approveHostedPlan(rawIntent:unknown,currentPolicy:unknown,storedDecision:unknown,now=Date.now()){
  const plan=proposeHostedPlan(rawIntent,currentPolicy);
  const decision=approval.safeParse(storedDecision);
  if(!decision.success||!epoch.safeParse(now).success||now>=decision.data.validUntil||
    !timingSafeEqual(Buffer.from(decision.data.actionDigest,'hex'),Buffer.from(plan.actionDigest,'hex')))
    throw deny();
  return plan;
}

const evidence=z.strictObject({
  actionDigest:digest,imageDigest:digest,workspaceId:ref,mode,network:z.literal('none'),
  credentials:z.literal('none'),snapshot:z.literal('none'),expiresAt:epoch,
});
// Only evaluate a validated provider observation. This is not a proof that the
// provider is trustworthy or a reason to start when capability is not verified.
export function matchesHostedIsolation(plan:HostedPlan,observed:unknown,startedAt:number,now:number){
  const result=evidence.safeParse(observed);
  if(!result.success||!epoch.safeParse(startedAt).success||!epoch.safeParse(now).success||now<startedAt)return false;
  const e=result.data;
  return e.actionDigest===plan.actionDigest&&e.imageDigest===plan.imageDigest&&e.workspaceId===plan.workspaceId&&
    e.mode===plan.mode&&e.expiresAt>now&&e.expiresAt-startedAt<=plan.seconds*1000;
}
