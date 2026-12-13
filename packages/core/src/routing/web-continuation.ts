/** A proposed topic, title match or previously approved start can never
 * authorize a new instruction. The host supplies the original Web task and
 * its current registration. Only the matching live writer can consume it. */
type WebTask=Readonly<{
  tenant:string;actor:string;id:string;driverId:string;channel:string;installation:string;thread:string;
  state:string;externalId:string|null;cancelPending:number;approval?:{id:string;state:string;actionDigest:string}|null;
}>;
type WebScope=Readonly<{
  tenant:string;actor:string;workspace:string;id:string;approvalId:string;
}>;
type WorkNode=Readonly<{tenant:string;owner:string;workspace:string;id:string;rootId:string;parentId:string|null;mode:string;depth:number;active:boolean}>;

// Staging a message never changes the existing 30 s permission window.
// A live queue can wait without blocking the turn's control messages.
export const followupPolicy=Object.freeze({
  waitingMs:60_000,
  approvalMs:30_000,
  canClaim(atTurnEnd:boolean,fromChat:boolean){return !fromChat||atTurnEnd;},
});

export function webContinuationTarget(scope:WebScope,task:WebTask|undefined,node:WorkNode|undefined){
  if(!task||!node||task.id!==scope.id||node.id!==task.id||node.rootId!==task.id||node.parentId!==null||node.depth!==0||
    node.mode!=='direct'||node.workspace!==scope.workspace||node.tenant!==scope.tenant||node.owner!==scope.actor||
    task.tenant!==scope.tenant||task.actor!==scope.actor||task.driverId!=='local-acp'||
    task.channel!=='web'||task.installation!=='runtime'||task.thread!=='direct'||
    task.approval?.state!=='approved'||task.approval.id!==scope.approvalId||task.cancelPending!==0)return;
  if(task.state==='running'&&node.active&&task.externalId)return {kind:'attached' as const,runId:task.externalId};
  // No execution right is reserved or transferred during cold start. A
  // waiting message cannot be approved until the actual insertion receipt.
  if((task.state==='submitting'||task.state==='queued')&&task.externalId===null)
    return {kind:'waiting' as const,approvalId:task.approval.id};
}
