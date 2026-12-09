import {mkdtemp,mkdir,readFile,realpath,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {startLocalRuntime} from '../../apps/server/src/runtime/local.ts';
import {initLocalToken,readLocalToken} from '../../packages/protocol/src/local/token.ts';

const testCases=[
  ['no_status','confirmed','unknown',['initialize']],
  ['authenticated','confirmed','authenticated',['initialize','auth/status']],
  ['unauthenticated','confirmed','unauthenticated',['initialize','auth/status']],
  ['not_required','confirmed','not_required',['initialize','auth/status']],
  ['error','confirmed','unknown',['initialize','auth/status']],
  ['unrecognized_future_state','confirmed','unknown',['initialize','auth/status']],
  ['wrong_version','version_mismatch','unknown',['initialize']],
] as const;
it.skipIf(process.getuid===undefined).each(testCases)('separates enrollment and ACP readiness: %s',async(scenario,handshake,authentication,methods)=>{
  const base=await realpath(await mkdtemp(join(tmpdir(),'rundo-agent-readiness-')));
  const directory=join(base,'private'),log=join(base,'rpc.log'),root=join(base,'work');
  let service:Awaited<ReturnType<typeof startLocalRuntime>>|undefined;
  try{
    await mkdir(root,{mode:0o700});
    await initLocalToken(directory);
    const token=await readLocalToken(directory);
    service=await startLocalRuntime({directory,tenant:'fixture',owner:'fixture',port:0,
      agent:{label:'Fixture ACP',workspace:'fixture',root,executable:await realpath(process.execPath),args:[
        fileURLToPath(new URL('../helpers/acp-readiness-peer.mjs',import.meta.url)),scenario,log,
      ]}});
    const url=service.url+'/v1/runtime/tasks/agent-readiness';
    const send=(body:object,credential?:string)=>fetch(url,{method:'POST',headers:{
      'content-type':'application/json',...(credential?{authorization:'Bearer rundo-owner-'+credential}:{}),
    },body:JSON.stringify(body)});
    expect((await send({})).status).toBe(401);
    expect((await send({executable:'/untrusted'},token)).status).toBe(400);
    await expect(readFile(log)).rejects.toThrow();
    const result=await send({},token);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(await result.json()).toEqual({registration:'registered',label:'Fixture ACP',handshake,authentication});
    expect((await readFile(log,'utf8')).trim().split('\n')).toEqual(methods);
  }finally{await service?.close();await rm(base,{recursive:true,force:true});}
},8000);
