export const SessionToolNames=Object.freeze(['session_spawn','session_send','session_await','session_read','session_close'] as const);
export type SessionToolName=(typeof SessionToolNames)[number];
export type SessionNode=Readonly<{
  id:string;parentId:string|null;rootId:string;tenant:string;owner:string;workspace:string;
  depth:number;mode:'direct'|'orchestrate';active:boolean;
}>;
type SessionIntent=Readonly<
  {tool:'session_spawn';parentId:string} |
  {tool:'session_read'|'session_send'|'session_close';targetId:string} |
  {tool:'session_await';targetIds:readonly string[];seconds:number}
>;
const depthLimit=2;
const scope=(a:SessionNode,b:SessionNode)=>a.rootId===b.rootId&&a.tenant===b.tenant&&a.owner===b.owner&&a.workspace===b.workspace;
const clean=(node:SessionNode)=>Number.isSafeInteger(node.depth)&&node.depth>=0&&node.depth<=depthLimit&&
  (node.depth===0?node.id===node.rootId&&node.parentId===null:node.id!==node.rootId&&Boolean(node.parentId));

/** A non-leaf orchestrator needs discovery during session/new. Invocation
 * also requires an attached, active parent and a fresh ancestry check. */
export function needsSessionTools(node:SessionNode){
  return node.mode==='orchestrate'&&node.depth<depthLimit;
}
export function discoverSessionTools(node:SessionNode):readonly SessionToolName[]{
  return clean(node)&&needsSessionTools(node)?SessionToolNames:[];
}
export function sessionTools(node:SessionNode):readonly SessionToolName[]{
  return node.active?discoverSessionTools(node):[];
}

/** The caller must load node identities from trusted storage; a tool payload never supplies scope. */
export function permitsSessionTool(source:SessionNode,intent:SessionIntent,load:(id:string)=>SessionNode|undefined):boolean{
  if(!sessionTools(source).includes(intent.tool))return false;
  const owned=(id:string):SessionNode|undefined=>{const node=load(id);return node?.id===id&&clean(node)&&scope(source,node)?node:undefined;};
  // Compare true ancestry, not just tree ID: a child cannot inspect or act on a sibling.
  const descendant=(id:string,needsActive=false)=>{
    const target=owned(id);
    if(!target||target.depth<=source.depth||(needsActive&&!target.active))return false;
    let node:SessionNode=target;
    while(node.depth>source.depth){
      const parent:SessionNode|undefined=node.parentId===null?undefined:owned(node.parentId);
      if(!parent||parent.depth!==node.depth-1)return false;
      node=parent;
    }
    return node.id===source.id;
  };
  if(intent.tool==='session_spawn')return intent.parentId===source.id;
  if(intent.tool==='session_read')return intent.targetId===source.id||descendant(intent.targetId);
  if(intent.tool==='session_send'||intent.tool==='session_close')return descendant(intent.targetId,true);
  if(intent.tool==='session_await'){
    const ids=intent.targetIds;
    return Number.isSafeInteger(intent.seconds)&&intent.seconds>=1&&intent.seconds<=10&&ids.length>=1&&ids.length<=8&&
      new Set(ids).size===ids.length&&ids.every(id=>descendant(id));
  }
  return false;
}
