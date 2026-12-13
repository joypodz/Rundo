import {projectAcpV2ModelOptions} from '../acp/v2-options.ts';
import {codexPermissions,supportsCodexPermissions} from '@rundo/core';
import {isCodexPermissionBridge} from './codex-launch.ts';
import {codexFastMode} from './acp-selection.ts';
import {allowsAcpSession,withLocalAcpV2,type LocalAgent} from './acp-stdio.ts';
import {workspaceSafetyFuse,type WorkspaceGrant} from './safety-fuse.ts';
import type {AcpChoiceCatalog,AcpSetting} from '@rundo/protocol/acp-web';
export type {AcpChoiceCatalog} from '@rundo/protocol/acp-web';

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

/** Explicit discovery only. No prompts, tools, MCP, login or provider error
 * text. To inspect a different model's reasoning choices, set only that
 * advertised model on this disposable session. Never set a permission here. */
export async function inspectEnrolledAcpOptions(agent:LocalAgent,grant:WorkspaceGrant,signal:AbortSignal,current:()=>boolean,forModel?:AcpSetting){
  if(!current()||signal.aborted||agent.cwd!==grant.root)return;
  try{
    const guard=await workspaceSafetyFuse(grant,current);
    return await withLocalAcpV2(agent,agent.codexLaunch?11_500:3000,signal,async(ctx,init,stop,_admission,observeAuth)=>{
      if(!await allowsAcpSession(ctx,init,stop,observeAuth))return;
      await guard.assertRoot();stop.throwIfAborted();
      const session=await ctx.buildSession({cwd:grant.root,additionalDirectories:[],mcpServers:[]})
        .start({cancellationSignal:stop,stopWaitingOnCancel:true});
      try{
        await guard.assertRoot();stop.throwIfAborted();
        let choices=menu(session.configOptions);
        if(!current()||!choices)return;
        if(forModel){
          const match=(m:AcpSetting)=>m.configId===forModel.configId&&m.value===forModel.value;
          const target=choices.models.find(match);
          if(!target||target.configId==='mode')return;
          if(!target.current){
            const updated=await session.setConfigOption({type:'id',configId:target.configId,value:target.value},
              {cancellationSignal:stop,stopWaitingOnCancel:true});
            await guard.assertRoot();stop.throwIfAborted();
            choices=menu(session.configOptions);
            if(!current()||!menu(updated.configOptions)?.models.find(match)?.current||!choices?.models.find(match)?.current)return;
          }
        }
        return supportsCodexPermissions(isCodexPermissionBridge(agent.codexLaunch?.adapter),init.info)?
          {...choices,permissions:codexPermissions(session.configOptions)?.allowed??[],fast:codexFastMode(session.configOptions)}:choices;
      }finally{session.dispose();}
    },undefined,current);
  }catch{return;}
}
