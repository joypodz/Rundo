import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {lstat,mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {startLocalRuntime} from '../../apps/server/src/runtime-local.ts';
import {initLocalToken,readLocalToken} from '../../packages/protocol/src/local-token.ts';

it.skipIf(process.platform==='win32')('serves an explicitly enrolled local workspace without opening a linked DB',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-runtime-local-')));
  const directory=join(root,'owner');
  let close:(()=>Promise<void>)|undefined;
  try{
    await initLocalToken(directory);
    const executable=await realpath(process.execPath),agent={workspace:'fixture',root,executable,args:[]};
    const config={directory,owner:'owner',tenant:'fixture',port:0,agent};
    const other=join(root,'untouched'),db=join(directory,'runtime.sqlite');
    await writeFile(other,'not a database',{mode:0o600});
    await symlink(other,db);
    await expect(startLocalRuntime(config)).rejects.toThrow();
    expect((await lstat(other)).size).toBe(14);
    await rm(db);
    const handle=await startLocalRuntime(config);close=handle.close;
    expect((await lstat(db)).mode&0o777).toBe(0o600);
    expect(await (await fetch(handle.url+'/healthz')).json()).toEqual({ok:true});
    const console=await fetch(handle.url+'/runtime/');
    expect(console.status).toBe(200);
    expect(console.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(console.headers.get('cache-control')).toBe('no-store');
    expect(await console.text()).toContain('本机任务');
    const script=await (await fetch(handle.url+'/runtime/runtime.js')).text();
    expect(script).toContain('output.textContent');
    expect(script).not.toMatch(/(?:localStorage|sessionStorage|innerHTML)/);
    const token=await readLocalToken(directory);
    const denied=await fetch(handle.url+'/v1/runtime/tasks/not-a-task',{headers:{authorization:'Bearer '+token}});
    expect(denied.status).toBe(401);
    const unknown=await fetch(handle.url+'/v1/runtime/tasks/not-a-task',{headers:{authorization:'Bearer rundo-owner-'+token}});
    expect(unknown.status).toBe(404);
  }finally{try{await close?.();}finally{await rm(root,{recursive:true,force:true});}}
});

it.skipIf(process.platform==='win32')('runs the explicit production command without emitting tokens, arguments or workspace paths',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-runtime-command-')));
  const directory=join(root,'owner');
  try{
    await initLocalToken(directory);
    const input=join(directory,'server.json'),executable=await realpath(process.execPath);
    await writeFile(input,JSON.stringify({directory,owner:'owner',tenant:'fixture',port:0,
      agent:{workspace:'fixture',root,executable,args:[]}}),{mode:0o600});
    const command=fileURLToPath(new URL('../../apps/server/src/production-local-cli.ts',import.meta.url));
    const child=spawn(process.execPath,[command,'--config',input],{
      cwd:root,env:{PATH:'',LANG:'C.UTF-8'},stdio:['ignore','pipe','pipe'],
    });
    const exited=once(child,'close');
    const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
    try{
      const [line]=await once(lines,'line',{signal:AbortSignal.timeout(3000)});
      expect(line).not.toContain(root);
      expect(line).not.toContain(await readLocalToken(directory));
      const status=JSON.parse(line);
      expect(status).toEqual({ready:true,url:expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/)});
      expect((await fetch(status.url+'/healthz')).status).toBe(200);
      child.kill('SIGTERM');
      expect((await exited)[0]).toBe(0);
    }finally{
      lines.close();
      if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
      await exited;
    }
  }finally{await rm(root,{recursive:true,force:true});}
});

it.skipIf(process.platform==='win32')('rejects an invalid optional PostgreSQL configuration without creating SQLite state',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-pg-no-fallback-')));
  try{
    const config=join(root,'postgres.json');
    const credential='synthetic-secret-not-for-output';
    await writeFile(config,JSON.stringify({local:{directory:root},
      postgres:{url:'invalid://'+credential+'@example.test',schema:'rundo_runtime'}}),{mode:0o600});
    const command=fileURLToPath(new URL('../../apps/server/src/production-postgres-cli.ts',import.meta.url));
    const child=spawn(process.execPath,[command,'--config',config],{
      cwd:root,env:{PATH:'',LANG:'C.UTF-8'},stdio:['ignore','pipe','pipe'],
    });
    let diagnostics='';
    child.stderr.on('data',chunk=>{diagnostics+=String(chunk);});
    const [code]=await once(child,'close');
    expect(code).toBe(1);
    expect(diagnostics).toContain('未退回 SQLite');
    expect(diagnostics).not.toContain(credential);
    await expect(lstat(join(root,'runtime.sqlite'))).rejects.toThrow();
  }finally{await rm(root,{recursive:true,force:true});}
});
