import type {RequestPermissionRequest,RequestPermissionResponse} from '@agentclientprotocol/sdk/experimental/v2/unstable';
import type {workspaceSafetyFuse} from './safety-fuse.ts';

type Guard=Awaited<ReturnType<typeof workspaceSafetyFuse>>;
export type AcpReadPermissionRequest=RequestPermissionRequest;
export type PermissionReadReview=Readonly<{owner:string;workspace:string;taskId:string;sessionId:string;toolCallId:string;path:string}>;
export type ReviewAcpReadPermission=(review:PermissionReadReview,signal:AbortSignal)=>Promise<boolean>;
const key=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const deny=():RequestPermissionResponse=>({outcome:{outcome:'cancelled'}});

async function answer(review:ReviewAcpReadPermission,value:PermissionReadReview,signal:AbortSignal){
  if(signal.aborted)return false;
  let abort=()=>{};
  const wait=new Promise<boolean>(resolve=>{
    abort=()=>resolve(false);
    signal.addEventListener('abort',abort,{once:true});
  });
  try{return await Promise.race([wait,review(value,signal)])===true&&!signal.aborted;}
  finally{signal.removeEventListener('abort',abort);}
}

/** Optional ACP approval policy, not an OS sandbox or a file-reading implementation. */
export function readPermissionGate(config:Readonly<{
  owner:string;workspace:string;taskId:string;guard:Guard;
  inScope:(sessionId:string)=>boolean;review:ReviewAcpReadPermission;
}>){
  const seen=new Set<string>();
  let pending=false;
  return async (request:RequestPermissionRequest,signal:AbortSignal):Promise<RequestPermissionResponse>=>{
    const {guard,owner,workspace,taskId,review,inScope}=config;
    if(signal.aborted||pending||seen.size>=16||!inScope(request.sessionId))return deny();
    const subject=request.subject;
    if(subject?.type!=='tool_call'||!('toolCall' in subject))return deny();
    const call=subject.toolCall;
    if(!call||typeof call!=='object'||!('kind' in call)||call.kind!=='read'||
      !('toolCallId' in call)||typeof call.toolCallId!=='string'||!key.test(call.toolCallId)||seen.has(call.toolCallId)||
      !('locations' in call)||!Array.isArray(call.locations)||call.locations.length!==1)return deny();
    const path=call.locations[0]?.path;
    if(typeof path!=='string'||path.length>4096)return deny();
    // Never approve a request that claims one location but carries a different argument.
    if('rawInput' in call&&call.rawInput!=null){
      const value=call.rawInput;
      if(typeof value!=='object'||!('path' in value)||value.path!==path||Object.keys(value).length!==1)return deny();
    }
    const options=request.options;
    if(!Array.isArray(options)||options.length<1||options.length>8||
      options.some(value=>typeof value.optionId!=='string'||!key.test(value.optionId))||
      new Set(options.map(value=>value.optionId)).size!==options.length)return deny();
    const once=options.filter(value=>value.kind==='allow_once');
    const [allowOnce,extra]=once;
    if(!allowOnce||extra)return deny();
    const sessionId=request.sessionId,toolCallId=call.toolCallId,optionId=allowOnce.optionId;
    const permission=Object.freeze({owner,workspace,taskId,sessionId,toolCallId,path});
    seen.add(toolCallId);
    pending=true;
    try{
      // Validate physical workspace membership before showing a prompt, and recheck after the wait.
      const initial=await guard.inspectRead(permission);
      const bound=AbortSignal.any([signal,AbortSignal.timeout(25_000)]);
      if(!inScope(sessionId)||!await answer(review,permission,bound))return deny();
      const fresh=await guard.inspectRead(permission);
      if(bound.aborted||!inScope(sessionId)||initial.file.dev!==fresh.file.dev||initial.file.ino!==fresh.file.ino)return deny();
      return {outcome:{outcome:'selected',optionId}};
    }catch{return deny();}
    finally{pending=false;}
  };
}
