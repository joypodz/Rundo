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
    const guard=fileURLToPath(new URL('../../scripts/guard-production-imports.mjs',import.meta.url));
    // Exercise the actual CLI's resolved startup imports before it rejects the synthetic config.
    const child=spawn(process.execPath,['--import',guard,command,'--config',config],{
      cwd:root,env:{PATH:'',LANG:'C.UTF-8'},stdio:['ignore','pipe','pipe'],
    });
    let diagnostics='';
    child.stderr.on('data',chunk=>{diagnostics+=String(chunk);});
    const [code]=await once(child,'close');
    expect(code).toBe(1);
    expect(diagnostics).toContain('未退回 SQLite');
    expect(diagnostics).not.toContain('RUNDO_PRODUCTION_IMPORT_GUARD');
    expect(diagnostics).not.toContain(credential);
    await expect(lstat(join(root,'runtime.sqlite'))).rejects.toThrow();
  }finally{await rm(root,{recursive:true,force:true});}
});

it.skipIf(process.platform==='win32')('only closes an enrolled production task after attributed output and an empty background are confirmed',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-runtime-terminal-')));
  const agentRoot=join(root,'fixture');
  const {mkdir}=await import('node:fs/promises');
  await mkdir(agentRoot);
  try{
    const executable=await realpath(process.execPath),peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
    for(const mode of ['proved-terminal','busy-terminal']){
      const directory=join(root,mode);
      await initLocalToken(directory);
      const token=await readLocalToken(directory);
      const handle=await startLocalRuntime({directory,owner:'owner',tenant:'fixture',port:0,
        agent:{workspace:'fixture',root:agentRoot,executable,args:[peer,mode],searchPath:[agentRoot]}});
      try{
        const base='/v1/runtime/tasks';
        const call=(path:string,body?:object)=>fetch(handle.url+path,{method:body?'POST':'GET',
          headers:{authorization:'Bearer rundo-owner-'+token},body:body?JSON.stringify(body):undefined});
        const response=await call(base,{messageId:crypto.randomUUID(),text:'synthetic approved text'});
        const {task}=await response.json() as {task:{id:string;approval:{id:string;actionDigest:string}}};
        const route=base+'/'+task.id;
        expect((await call(route+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'})).status).toBe(200);
        await expect.poll(async()=>((await (await call(route+'/output')).json()) as {chunks:{text:string}[]}).chunks.at(0)?.text,
          {timeout:2500}).toBe('fixture output');
        if(mode==='proved-terminal'){
          await expect.poll(async()=>((await (await call(route)).json()) as {task:{state:string}}).task.state,
            {timeout:2500}).toBe('succeeded');
        }else{
          await new Promise(resolve=>setTimeout(resolve,400));
          const timeline=await (await call(route+'/timeline')).json() as {items:{state:string}[]};
          expect(timeline.items.some(item=>item.state==='succeeded')).toBe(false);
          expect(((await (await call(route)).json()) as {task:{state:string}}).task.state).toBe('running');
        }
      }finally{await handle.close();}
    }
  }finally{await rm(root,{recursive:true,force:true});}
},7000);

it.skipIf(process.platform==='win32')('enrols explicit tool paths and revokes an in-place executable change',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-physical-entry-')));
  const directory=join(root,'owner'),bin=join(root,'bin'),executable=join(root,'agent');
  const {chmod,mkdir,lstat}=await import('node:fs/promises');
  const {enrollLocalRuntime}=await import('../../apps/server/src/runtime-local-enrollment.ts');
  try{
    await initLocalToken(directory);
    await mkdir(bin,{mode:0o700});await writeFile(executable,'fixture v1',{mode:0o700});
    const config={directory,owner:'owner',tenant:'fixture',port:0,agent:{workspace:'fixture',root,executable,
      args:[],searchPath:[bin]}};
    const who={tenant:'fixture',actor:'owner'},enrolled=await enrollLocalRuntime(config);
    expect((await enrolled.bind(who))?.agent.searchPath).toEqual([bin]);
    const inode=(await lstat(executable)).ino;
    await writeFile(executable,'fixture v2 changed');
    expect((await lstat(executable)).ino).toBe(inode);
    expect(await enrolled.bind(who)).toBeUndefined();
    await chmod(bin,0o777);
    await expect(enrollLocalRuntime(config)).rejects.toThrow();
    await expect(enrollLocalRuntime({...config,agent:{...config.agent,searchPath:[bin+':malformed']}})).rejects.toThrow();
    enrolled.close();
  }finally{await rm(root,{recursive:true,force:true});}
});
