import {constants} from 'node:fs';
import {access,stat} from 'node:fs/promises';
import {delimiter,isAbsolute,join} from 'node:path';
import {previewToken} from '@rundo/protocol/local-preview';

const agentTools=['codex','claude','gemini','qoder'] as const;

export async function doctorOffline(env:NodeJS.ProcessEnv=process.env,platform=process.platform){
  // Only report whether fixed executable names are present. Never launch a PATH candidate.
  const dirs=[...new Set((env.PATH??'').split(delimiter).filter(isAbsolute))].slice(0,64);
  const suffixes=platform==='win32'?['.exe','.cmd','.bat']:[''];
  const detected=await Promise.all(agentTools.map(async name=>{
    for(const dir of dirs)for(const suffix of suffixes){
      const candidate=join(dir,name+suffix);
      try{
        if(!(await stat(candidate)).isFile())continue;
        await access(candidate,constants.X_OK);
        return {name,found:true};
      }catch{/* Missing or inaccessible is not available. */}
    }
    return {name,found:false};
  }));
  let localCredentials:'ready'|'not-ready'='not-ready';
  try{await previewToken(env);localCredentials='ready';}catch{/* Do not print values, paths, or filesystem errors. */}
  return {mode:'offline',nodeMajor:Number(process.versions.node.split('.')[0]),localCredentials,detected};
}
