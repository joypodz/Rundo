/** Matching a new Web receipt lets a client finish a user-initiated
 * send-and-approve action. It never grants permission by itself. */
type Actor=Readonly<{tenant:string;actor:string}>;
type Pending=Actor&Readonly<{
  channel:string;installation:string;thread:string;text:string;driverId:string;
  state:string;externalId:string|null;cancelPending:number;
  approval?:Readonly<{action:string;state:string;expiresAt:number}>;
}>;
type Inputs=Readonly<{
  owner:Actor;expectedScope?:string;requestedScope?:string;now:number;
  duplicate:boolean;direct:boolean;customized:boolean;text:string;task:Pending;
  profile?:Readonly<{requested:string;current?:string;workspaceMatches:boolean;agentMatches:boolean;
    selectionMatches:boolean;permission?:string;codex:boolean}>;
}>;
export function matchesSendReview(f:Inputs){
  const t=f.task,a=t.approval;
  const profile=f.profile;
  if(profile&&(!/^[a-f0-9]{64}$/.test(profile.requested)||profile.current!==profile.requested||
    !profile.workspaceMatches||!profile.agentMatches||!profile.selectionMatches||
    (profile.codex?profile.permission!=='auto':profile.permission!==undefined)))return false;
  return !!f.expectedScope&&f.requestedScope===f.expectedScope&&f.duplicate===false&&f.direct&&!f.customized&&
    t.tenant===f.owner.tenant&&t.actor===f.owner.actor&&t.channel==='web'&&t.installation==='runtime'&&t.thread==='direct'&&
    t.driverId==='local-acp'&&t.state==='queued'&&t.externalId===null&&t.cancelPending===0&&
    a?.action==='start'&&a.state==='pending'&&Number.isSafeInteger(f.now)&&f.now>=0&&a.expiresAt>f.now&&
    !!f.text.trim()&&t.text===f.text;
}
