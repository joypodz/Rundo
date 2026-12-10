import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {request} from 'node:http';
import {mkdir,mkdtemp,readFile,readdir,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {discoveryGuideReason} from '../../scripts/dev-guide.ts';

it.skipIf(!process.getuid)('only ordinary interactive fresh discovery enters guide; a real, broken or explicitly selected setup is never replaced',async()=>{
  const home=await realpath(await mkdtemp(join(tmpdir(),'rundo-guide-selection-')));
  const env={PATH:'',HOME:home};
  try{
    expect(await discoveryGuideReason([],true,env,home)).toContain('未检测到');
    expect(await discoveryGuideReason([],false,env,home)).toBeUndefined();
    expect(await discoveryGuideReason(['--guide'],false,env,home)).toContain('未检测到');
    expect(await discoveryGuideReason(['--driver=codex'],true,env,home)).toBeUndefined();
    expect(await discoveryGuideReason([],true,{...env,RUNDO_DEV_ADAPTER:'/stale.js'},home)).toBeUndefined();
    await expect(discoveryGuideReason([],true,{...env,RUNDO_DEV_ADAPTER:'relative'},home)).rejects.toThrow('无效');
    await expect(discoveryGuideReason(['--guide','--driver=fake'],false,env,home)).rejects.toThrow('不能');
    const pkg=join(home,'.rundo-adapters','codex','node_modules','@agentclientprotocol','codex-acp');
    await mkdir(pkg,{recursive:true,mode:0o700});
    await writeFile(join(pkg,'package.json'),JSON.stringify({name:'@agentclientprotocol/codex-acp',bin:{'codex-acp':'x.js'}}));
    await writeFile(join(pkg,'x.js'),'throw Error("must never start");');
    expect(await discoveryGuideReason([],true,env,home)).toBeUndefined();
    await expect(discoveryGuideReason(['--guide'],false,env,home)).rejects.toThrow('已找到 Codex ACP');
    const registered=join(home,'.rundo');await mkdir(registered);
    await writeFile(join(registered,'server.json'),'broken');
    expect(await discoveryGuideReason([],true,env,home)).toBeUndefined();
    await expect(discoveryGuideReason(['--guide'],false,env,home)).rejects.toThrow('已有登记');
  }finally{await rm(home,{recursive:true,force:true});}
});

it.skipIf(!process.getuid)('real loopback guide is static and read-only, discloses no host data, starts no agent and creates no state',async()=>{
  const home=await realpath(await mkdtemp(join(tmpdir(),'rundo-guide-http-')));
  const secret='synthetic-private-value',marker=join(home,'unexpected-start');
  const cli=join(home,'codex');await writeFile(cli,'#!/bin/sh\n: > '+JSON.stringify(marker),{mode:0o700});
  const script=fileURLToPath(new URL('../../scripts/dev.mjs',import.meta.url));
  const child=spawn(process.execPath,[script,'--guide'],{env:{HOME:home,TMPDIR:home,PATH:home,OPENAI_API_KEY:secret},stdio:['ignore','pipe','pipe']});
  const closed=once(child,'close');void closed.catch(()=>{});
  const lines=createInterface({input:child.stdout});
  const signal=AbortSignal.timeout(8000);
  try{
    const [line]=await once(lines,'line',{signal});const {ready,mode,guide}=JSON.parse(line) as {ready:boolean;mode:string;guide:string};
    expect(ready).toBe(false);expect(mode).toBe('guide');expect(guide).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/setup$/);
    const url=new URL(guide);const options={signal,redirect:'error' as const};
    const get=await fetch(guide,options);expect(get.status).toBe(200);expect(get.headers.get('cache-control')).toBe('no-store');
    expect(get.headers.get('content-security-policy')).toContain("form-action 'none'");
    const html=await get.text();expect(html).toContain('这里还不能聊天或执行任务');expect(html).toContain('--codex-path');
    expect(html).not.toMatch(/<script|<input|<form|dev_token|rundo-dev=|detected/i);expect(html).not.toContain(home);expect(html).not.toContain(secret);
    expect(await (await fetch(guide,{...options,method:'HEAD'})).text()).toBe('');
    expect((await fetch(guide,{...options,method:'POST',body:'codex'})).status).toBe(405);
    expect((await fetch(guide,{...options,headers:{origin:'https://outside.invalid'}})).status).toBe(403);
    const badHost=await new Promise<number|undefined>((resolve,reject)=>{
      const r=request(url,{headers:{host:'outside.invalid'},signal},res=>{res.resume();resolve(res.statusCode);});r.on('error',reject);r.end();
    });
    expect(badHost).toBe(403);
    for(const path of ['/v1/runtime/tasks','/v1/runtime/dev/connect','/chat','/setup?exe=codex','/login']){
      expect((await fetch(url.origin+path,{...options,method:'POST'})).status).toBe(404);
    }
    expect(await readdir(home)).toEqual(['codex']);await expect(readFile(marker)).rejects.toMatchObject({code:'ENOENT'});
  }finally{lines.close();child.kill('SIGTERM');await closed;await rm(home,{recursive:true,force:true});}
},12000);
