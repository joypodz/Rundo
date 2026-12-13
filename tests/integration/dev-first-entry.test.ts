import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {chmod,lstat,mkdir,mkdtemp,readFile,readdir,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {expect,it} from 'vitest';
const entry=fileURLToPath(new URL('../../scripts/dev.mjs',import.meta.url));
const exec=promisify(execFile);

it.skipIf(!process.getuid)('clean checkout, native-only, no-TTY and broken registration give actionable diagnostics without side effects',async()=>{
  const home=await realpath(await mkdtemp(join(tmpdir(),'rundo-first-entry-')));
  try{
    const env={PATH:home,HOME:home,TMPDIR:home,LANG:'C.UTF-8'};
    const run=(...a:string[])=>exec(process.execPath,[entry,...a],{env,timeout:8000});
    await expect(run('--auto','--doctor')).rejects.toMatchObject({code:1,stderr:expect.stringMatching(/未检测到.*不需要 server.json/)});
    await writeFile(join(home,'codex'),'#!/bin/sh\nexit 1',{mode:0o700});
    await expect(run('--auto')).rejects.toMatchObject({code:1,stderr:expect.stringMatching(/检测到本机 codex.*不是 Codex ACP/)});
    expect((await run('--local-codex','--help')).stdout).toContain('pnpm dev:codex');
    await expect(run('--guide','--driver=fake')).rejects.toMatchObject({code:1,stderr:expect.stringContaining('不能与其他选项组合')});
    await expect(run('--select')).rejects.toMatchObject({code:1,stderr:expect.stringContaining('交互式终端')});
    const adapter=join(home,'checked.mjs');await writeFile(adapter,'throw Error("doctor executed adapter")');
    const {stdout}=await run('--','--driver=codex','--adapter',adapter,'--doctor');
    expect(stdout).toMatch(/自带的 Codex/);expect(stdout).toMatch(/未启动服务或 Agent/);
    expect((await readdir(home)).sort()).toEqual(['checked.mjs','codex']);
    await mkdir(join(home,'.rundo'),{mode:0o700});await writeFile(join(home,'.rundo','server.json'),'broken',{mode:0o600});
    await expect(run('--auto','--doctor')).rejects.toMatchObject({code:1,stderr:expect.stringContaining('CONFIG_JSON')});
    expect((await run('--doctor')).stdout).toContain('默认临时预览');
    expect((await run('--driver=fake','--doctor')).stdout).toContain('显式选择 Fake');
  }finally{await rm(home,{recursive:true,force:true});}
},24000);

it.skipIf(!process.getuid)('distinguishes a shared writable real parent from a broken link or non-executable Codex',async()=>{
  const home=await realpath(await mkdtemp(join(tmpdir(),'rundo-codex-path-')));
  try{
    const bin=join(home,'bin'),prefix=join(home,'prefix'),cask=join(prefix,'Caskroom');
    await mkdir(bin);await mkdir(cask,{recursive:true});
    const codex=join(cask,'codex'),alias=join(bin,'codex');
    await writeFile(codex,'exit 99',{mode:0o700});await symlink(codex,alias);
    const check=(...flags:string[])=>exec(process.execPath,[entry,'--driver=codex','--codex-path',alias,...flags],
      {env:{PATH:bin,HOME:home,TMPDIR:home,LANG:'C.UTF-8'},timeout:8000});
    await chmod(prefix,0o775);
    for(const flags of [[],['--doctor']])await expect(check(...flags)).rejects.toMatchObject({code:1,
      stderr:expect.stringMatching(/上级目录允许组内或其他用户写入.*没有回退到内置 Codex/)});
    await chmod(prefix,0o755);await chmod(codex,0o600);
    await expect(check('--doctor')).rejects.toMatchObject({code:1,stderr:expect.stringContaining('无权执行')});
    await rm(codex);
    await expect(check('--doctor')).rejects.toMatchObject({code:1,stderr:expect.stringContaining('符号链接的目标不存在')});
  }finally{await rm(home,{recursive:true,force:true});}
},24000);

it.skipIf(!process.getuid).each(['--local-codex','--driver=codex'])('browser HTTP -> approval -> exact %s native child via ACP, no ambient env or stale-pin fallback',async mode=>{
  const home=await realpath(await mkdtemp(join(tmpdir(),'rundo-first-native-')));
  const native=join(home,'native.mjs'),adapter=join(home,'adapter.mjs'),marker=join(home,'calls'),alias=join(home,'codex');
  const peer=new URL('../helpers/acp-authenticated-session-peer.mjs',import.meta.url).href;
  await writeFile(native,`#!${process.execPath}
process.argv.push('authenticated',${JSON.stringify(marker)});await import(${JSON.stringify(peer)});`,{mode:0o700});
  await symlink(native,alias);
  // Stand-in for the adapter and the separately installed native; neither is a vendor binary.
  await writeFile(adapter,`import {spawn} from 'node:child_process';
if(process.env.CODEX_PATH!==${JSON.stringify(native)}||process.env.NOT_FOR_AGENT||process.env.RUNDO_DEV_CODEX_PATH)process.exit(91);
const child=spawn(process.env.CODEX_PATH,[],{stdio:'inherit'});child.on('exit',code=>process.exitCode=code);`,{mode:0o600});
  const child=spawn(process.execPath,[entry,mode,'--adapter',adapter],{
    env:{PATH:home,HOME:home,TMPDIR:home,LANG:'C.UTF-8',...(mode==='--driver=codex'?{RUNDO_DEV_CODEX_PATH:alias}:{}),CODEX_PATH:'/must-not-inherit',NOT_FOR_AGENT:'not-for-child'},
    stdio:['ignore','pipe','pipe']});
  const closed=once(child,'close');void closed.catch(()=>{});
  const lines=createInterface({input:child.stdout}),signal=AbortSignal.timeout(14000);
  try{
    const [line]=await once(lines,'line',{signal});
    const ready=JSON.parse(line) as {chat:string;codexRuntime:string};
    expect(ready.codexRuntime).toBe('explicit-native');
    const url=new URL(ready.chat),headers={origin:url.origin,'sec-fetch-site':'same-origin','content-type':'application/json'};
    expect(url.hostname).toBe('127.0.0.1');
    const redeem=()=>fetch(url.origin+'/v1/runtime/dev/connect',{method:'POST',headers,signal,body:JSON.stringify({code:url.hash.slice('#rundo-dev='.length)})});
    const auth=await redeem();expect(auth.status).toBe(200);expect((await redeem()).status).toBe(409);
    const {token}=await auth.json() as {token:string};
    const api=(path:string,body?:object)=>fetch(url.origin+path,{method:body?'POST':'GET',signal,headers:{...headers,authorization:'Bearer rundo-owner-'+token},body:body?JSON.stringify(body):undefined});
    const queued=await api('/v1/runtime/tasks',{messageId:crypto.randomUUID(),text:'Synthetic only'});
    expect(queued.status).toBe(201);const {task}=await queued.json() as {task:{id:string;approval:{id:string;state:string;actionDigest:string}}};
    expect(task.approval.state).toBe('pending');await expect(lstat(marker)).rejects.toMatchObject({code:'ENOENT'});
    const path='/v1/runtime/tasks/'+task.id;
    expect((await api(path+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'})).status).toBe(200);
    for(;;){const {task:{state}}=await (await api(path)).json() as {task:{state:string}};
      if(state==='succeeded')break;expect(['queued','submitting','running']).toContain(state);await delay(40,undefined,{signal});}
    const original=await readFile(marker,'utf8');expect(original.trim().split('\n')).toEqual(['initialize','auth/status','session/new','session/prompt']);
    await writeFile(native,'throw Error("stale")');const readiness=await api('/v1/runtime/tasks/agent-readiness',{});
    expect(await readiness.text()).not.toContain('"handshake":"confirmed"');expect(await readFile(marker,'utf8')).toBe(original);
  }finally{lines.close();child.kill('SIGTERM');await closed;await rm(home,{recursive:true,force:true});}
},20000);
