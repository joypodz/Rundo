import {PreviewCapabilities} from '../../../../../packages/protocol/src/preview.ts';
import {readLoopbackJson} from '../loopback-json.ts';
import {constants} from 'node:fs';
import {access,stat} from 'node:fs/promises';
import {delimiter,isAbsolute,join} from 'node:path';
import {previewToken} from '../../../../../packages/protocol/src/local-preview.ts';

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

export async function doctorCapabilities(port:number,token:()=>Promise<string>=previewToken){
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('无效端口');
  const authorization='Bearer '+await token();
  let response:Response;
  try{
    response=await fetch('http://127.0.0.1:'+port+'/v1/mock/capabilities',{
      headers:{authorization},signal:AbortSignal.timeout(3000),redirect:'error',cache:'no-store',
    });
  }catch{throw Error('无法读取本地 Mock 能力。');}
  if(!response.ok){
    await response.body?.cancel().catch(()=>{});
    throw Error('本地 Mock 能力入口不可用或未授权。');
  }
  try{return PreviewCapabilities.parse(await readLoopbackJson(response,8192));}
  catch{throw Error('本地 Mock 能力响应无效。');}
}
