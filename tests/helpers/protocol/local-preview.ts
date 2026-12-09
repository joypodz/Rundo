import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {initLocalToken,readLocalToken} from '../../../packages/protocol/src/local/token.ts';

const unsafe=(stat:{mode:number;uid:number})=>(stat.mode&0o077)!==0||
  (process.getuid!==undefined&&stat.uid!==process.getuid());

import {agentRegistryDirectory as previewDataDir} from '../../../packages/protocol/src/local/agent-registry.ts';
export {previewDataDir};

export async function previewToken(env:NodeJS.ProcessEnv=process.env){
  if(env.RUNDO_PREVIEW_TOKEN!==undefined){
    if(env.RUNDO_PREVIEW_TOKEN.length<32||!(/^[\x21-\x7e]+$/).test(env.RUNDO_PREVIEW_TOKEN))
      throw new Error('RUNDO_PREVIEW_TOKEN 必须是至少 32 字符的可见 ASCII 字符串');
    return env.RUNDO_PREVIEW_TOKEN;
  }
  return readLocalToken(previewDataDir(env),false);
}

export async function initLocalPreview(env:NodeJS.ProcessEnv=process.env){
  if(env.RUNDO_PREVIEW_TOKEN!==undefined)throw new Error('当前使用环境变量令牌；请先清除该变量，再初始化本地令牌');
  return initLocalToken(previewDataDir(env),false);
}

/** Bound PEM reads and reject leaf links and nonregular files before reading. */
export async function readMockTlsPem(path:string,privateKey=false){
  try{
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try{
      const info=await file.stat();
      const max=64*1024;
      if(!info.isFile()||info.size<1||info.size>max||(privateKey&&(unsafe(info)||info.nlink!==1)))throw Error();
      const bytes=Buffer.alloc(max+1);
      let used=0;
      while(used<bytes.length){
        const {bytesRead}=await file.read(bytes,used,bytes.length-used);
        if(!bytesRead)break;
        used+=bytesRead;
      }
      if(used!==info.size)throw Error();
      return bytes.subarray(0,used);
    }finally{await file.close();}
  }catch{throw Error(privateKey?'Mock TLS 私钥必须是当前用户持有的私有普通文件。':'无法读取有效的本机 Mock TLS PEM 文件。');}
}

export function mockDeviceTlsPort(raw:string|undefined,httpPort:number){
  if(!raw||!(/^[1-9][0-9]{0,4}$/).test(raw)||Number(raw)>65535||Number(raw)===httpPort)
    throw Error('RUNDO_MOCK_DEVICE_TLS_PORT 必须是与预览 HTTP 不同的有效端口。');
  return Number(raw);
}

export { listRegisteredAgents, readManifest, checkHome, publicFields, errorCode, maxBytes } from '../../../packages/protocol/src/local/agent-registry.ts';
