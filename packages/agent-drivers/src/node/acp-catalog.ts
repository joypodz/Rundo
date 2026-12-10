import {projectAcpV2ModelOptions} from '../acp/v2-options.ts';
import {allowsAcpSession,withLocalAcpV2,type LocalAgent} from './acp-stdio.ts';
import {workspaceSafetyFuse,type WorkspaceGrant} from './safety-fuse.ts';

type Item=Readonly<{configId:string;value:string;name:string;current:boolean}>;
export type AcpChoiceCatalog=Readonly<{models:readonly Item[];efforts:readonly Item[];effortModel?:Readonly<{configId:string;value:string}>}>;
function menu(raw:unknown):AcpChoiceCatalog|undefined{
  const catalog=projectAcpV2ModelOptions(raw,true);
  const models=catalog.options.filter(x=>x.category==='model'),efforts=catalog.options.filter(x=>x.category==='thought_level');
  const model=models[0],effort=efforts[0];
  // If the provider advertises multiple interacting model settings, selecting just
  // one would not describe the intended model. Never pick one by order or label.
  if(catalog.status!=='available'||models.length!==1||!model)return;
  const flatten=(row:typeof model)=>row.options.flatMap(group=>'choices' in group?group.choices:[group])
    .map(({value,name})=>({configId:row.configId,value,current:value===row.currentValue,
      name:/^[\p{L}\p{M}\p{N} ()+.,_·-]{1,100}$/u.test(name)?name:value}));
  return {models:flatten(model),...(!effort||efforts.length!==1?{efforts:[]}:
    {efforts:flatten(effort),effortModel:{configId:model.configId,value:model.currentValue}})};
}

/** Explicit discovery only. One short-lived, empty session; no prompt, requested tools, MCP,
 * configuration write, sign-in or provider error text. Its catalog is not proof for a later session. */
export async function inspectEnrolledAcpOptions(agent:LocalAgent,grant:WorkspaceGrant,signal:AbortSignal,current:()=>boolean){
  if(!current()||signal.aborted||agent.cwd!==grant.root)return;
  try{
    const guard=await workspaceSafetyFuse(grant,current);
    return await withLocalAcpV2(agent,3000,signal,async(ctx,init,stop,_admission,observeAuth)=>{
      if(!await allowsAcpSession(ctx,init,stop,observeAuth))return;
      await guard.assertRoot();stop.throwIfAborted();
      const session=await ctx.buildSession({cwd:grant.root,additionalDirectories:[],mcpServers:[]})
        .start({cancellationSignal:stop,stopWaitingOnCancel:true});
      try{
        await guard.assertRoot();stop.throwIfAborted();
        return current()?menu(session.configOptions):undefined;
      }finally{session.dispose();}
    },undefined,current);
  }catch{return;}
}
