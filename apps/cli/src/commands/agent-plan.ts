import {access,lstat,realpath} from 'node:fs/promises';
import {constants} from 'node:fs';
import {delimiter,isAbsolute,join} from 'node:path';
import {BuiltinAgentNames,builtinAgent} from '@rundo/protocol/agent-catalog';

type ToolName='npm'|'pnpm'|'brew'|'qoder'|'codex-acp'|'claude-agent-acp';
async function present(name:ToolName,env:NodeJS.ProcessEnv,platform:NodeJS.Platform){
  const directories=[...new Set((env.PATH??'').split(platform==='win32'?';':delimiter).filter(isAbsolute))].slice(0,64);
  for(const dir of directories)for(const suffix of platform==='win32'?['.exe','.cmd']:['']){
    const path=join(dir,name+suffix);
    try{
      const canonical=await realpath(path);
      if(!(await lstat(canonical)).isFile())continue;
      await access(canonical,constants.X_OK);
      return true;
    }catch{/* Keep PATH, individual candidates, and errors private. */}
  }
  return false;
}

export async function builtInPlan(name:string,env:NodeJS.ProcessEnv=process.env,platform=process.platform){
  const candidate=builtinAgent(name);
  if(!candidate)throw Error('未知内置 Agent');
  const available=await present(candidate.executable as ToolName,env,platform);
  const recipes=candidate.manifest.installRecipes??[];
  const options=await Promise.all(recipes.filter(recipe=>recipe.manager!=='brew'||platform==='darwin').map(async recipe=>({
    packageManager:recipe.manager,
    available:await present(recipe.manager,env,platform),
    argv:recipe.manager==='brew'?['install',recipe.packageName]:
      recipe.manager==='pnpm'?['add','--global',recipe.packageName]:['install','--global',recipe.packageName],
  })));
  return {name:candidate.manifest.name,available,authStatus:'not-checked' as const,installedByRundo:false,
    options};
}
export const builtinCatalog=()=>BuiltinAgentNames.map(name=>{
  const {manifest}=builtinAgent(name)!;
  return {name,displayName:manifest.displayName,driver:manifest.driver,authType:manifest.authSchema?.authType};
});
