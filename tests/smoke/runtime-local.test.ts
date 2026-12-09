import {DatabaseSync} from 'node:sqlite';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {lstat,mkdir,mkdtemp,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it,vi} from 'vitest';
import {startLocalRuntime} from '../../apps/server/src/runtime/local.ts';
import {initLocalToken,readLocalToken} from '../../packages/protocol/src/local/token.ts';

it.skipIf(process.platform==='win32')('serves an explicitly enrolled local workspace without opening a linked DB',async()=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-runtime-local-')));
  const directory=join(root,'owner');
  let close:(()=>Promise<void>)|undefined;
  try{
    await initLocalToken(directory);
    const executable=await realpath(process.execPath),agent={workspace:'fixture',root,executable,args:[]};
    const config={directory,owner:'owner',tenant:'fixture',port:0,agent};
    for(const maxRunMinutes of [0,481,1.5])await expect(startLocalRuntime({...config,agent:{...agent,maxRunMinutes}})).rejects.toThrow();
    const other=join(root,'untouched'),db=join(directory,'runtime.sqlite');
    await writeFile(other,'not a database',{mode:0o600});
    await symlink(other,db);
    await expect(startLocalRuntime(config)).rejects.toThrow();
    expect((await lstat(other)).size).toBe(14);
    await rm(db);
    const handle=await startLocalRuntime(config);close=handle.close;
    expect((await lstat(db)).mode&0o777).toBe(0o600);
    expect(await (await fetch(handle.url+'/healthz')).json()).toEqual({ok:true});
    const console=await fetch(handle.url+'/');
    expect(console.status).toBe(200);
    expect(console.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(console.headers.get('cache-control')).toBe('no-store');
    expect(await console.text()).toContain('本机任务');
    const script=await (await fetch(handle.url+'/assets/workspace.js')).text();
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
  const {enrollLocalRuntime}=await import('../../apps/server/src/runtime/local-enrollment.ts');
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


it.skipIf(process.platform==='win32')('reports revoked local enrollment without discarding or launching an accepted Web task',async()=>{
  const base=await realpath(await mkdtemp(join(tmpdir(),'rundo-no-local-node-')));
  const directory=join(base,'owner'),root=join(base,'work');
  let handle:Awaited<ReturnType<typeof startLocalRuntime>>|undefined;
  try{
    await mkdir(root);
    await initLocalToken(directory);
    const token=await readLocalToken(directory);
    handle=await startLocalRuntime({directory,owner:'owner',tenant:'fixture',port:0,
      agent:{workspace:'fixture',root,executable:await realpath(process.execPath),args:[]}});
    const baseUrl=handle.url+'/v1/runtime/tasks';
    const call=(path:string,body?:object)=>fetch(baseUrl+path,{method:body?'POST':'GET',
      headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    expect(await (await call('/features')).json()).toMatchObject({executionAvailability:'registered'});
    await rename(root,join(base,'previous-work'));await mkdir(root);
    const input={text:'synthetic parked task',messageId:crypto.randomUUID()};
    const received=await call('',input);
    expect(received.status).toBe(201);
    const receipt=await received.json();
    expect(receipt).toMatchObject({executionAvailability:'no_executor',task:{state:'queued'}});
    expect(JSON.stringify(receipt)).not.toContain(root);
    const {id,approval}=receipt.task;
    const repeat=await call('',input);
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toMatchObject({duplicate:true,executionAvailability:'no_executor',task:{id}});
    expect((await call('/'+id+'/approval',{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'})).status).toBe(200);
    // Wait for the runtime's next real pump, then verify the approval hasn't been silently executed or dropped.
    await new Promise(resolve=>setTimeout(resolve,350));
    expect(await (await call('/'+id)).json()).toMatchObject({task:{state:'queued',approval:{id:approval.id,state:'approved'}}});
    expect(await (await call('')).json()).toMatchObject({executionAvailability:'no_executor',items:[{id,state:'queued'}]});
    expect(await (await call('/'+id+'/output?after=0')).json()).toEqual({chunks:[],nextAfter:0});
  }finally{try{await handle?.close();}finally{await rm(base,{recursive:true,force:true});}}
},8000);

it('keeps the same approval and starts the same task once when the selected execution path is restored',async()=>{
  const db=new DatabaseSync(':memory:'),identity={tenant:'fixture',actor:'owner'},ownerToken='af'.repeat(32);
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-restored-node-')));
  const executable=await realpath(process.execPath),peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const bind=vi.fn(async(_owner:typeof identity,task:{id:string})=>({agent:{cwd:root,executable,args:[peer,'ready',task.id+':start']},
    grant:{owner:identity.actor,workspace:'fixture',root},current:()=>true}));
  let availability:'no'|'yes'|'unknown'='no';
  const runtime=createRuntimeApp({db,owner:identity,ownerToken,driverId:'local-acp',localExecutionAvailable(){
    if(availability==='unknown')throw Error('private path must not escape');
    return availability==='yes';
  },hooks:{bind,onText(){},async reconcileResult(_task,result){
    if(result.stopReason==='end_turn')return {state:'succeeded',summary:'synthetic complete'};
  }}});
  const base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+ownerToken,'content-type':'application/json'};
  const call=(path:string,body?:object)=>runtime.app.request(base+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});
  try{
    const result=await call('',{messageId:crypto.randomUUID(),text:'synthetic approved text'});
    const {task,executionAvailability}=await result.json();
    expect(executionAvailability).toBe('no_executor');
    const route='/'+task.id;
    await call(route+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'});
    expect(await runtime.pump()).toBe(0);
    availability='unknown';
    expect(await runtime.pump()).toBe(0);
    const status=await (await call('')).text();
    expect(status).toContain('"executionAvailability":"unknown"');
    expect(status).not.toContain('private path');
    expect(bind).not.toHaveBeenCalled();
    availability='yes';
    expect(await (await call('')).json()).toMatchObject({executionAvailability:'registered'});
    await vi.waitFor(async()=>{
      await runtime.pump();
      expect(await (await call(route)).json()).toMatchObject({task:{id:task.id,state:'succeeded',
        approval:{id:task.approval.id,actionDigest:task.approval.actionDigest,state:'approved'}}});
    },{timeout:3500,interval:30});
    await runtime.pump();
    expect(bind).toHaveBeenCalledTimes(1);
  }finally{await runtime.close();db.close();await rm(root,{recursive:true,force:true});}
},8000);

it.skipIf(process.platform==='win32')('pins a stable local handoff configuration without exposing launch arguments',async()=>{
  const {enrollLocalRuntime}=await import('../../apps/server/src/runtime/local-enrollment.ts');
  const base=await realpath(await mkdtemp(join(tmpdir(),'rundo-local-handoff-revision-')));
  try{
    const directory=join(base,'owner'),root=join(base,'workspace');
    await mkdir(root);await initLocalToken(directory);
    const agent={workspace:'fixture',root,executable:await realpath(process.execPath),args:['synthetic-launch-argument'],handoffExitProof:true};
    const config={directory,owner:'owner',tenant:'fixture',port:0,agent};
    const first=await enrollLocalRuntime(config),reopened=await enrollLocalRuntime(config);
    const changed=await enrollLocalRuntime({...config,agent:{...agent,args:['updated-argument']}});
    const disabled=await enrollLocalRuntime({...config,agent:{...agent,handoffExitProof:false}});
    try{
      expect(first.handoffSource).toEqual({workspace:'fixture',configurationRevision:expect.stringMatching(/^[a-f0-9]{64}$/)});
      expect(reopened.handoffSource).toEqual(first.handoffSource);
      expect(changed.handoffSource?.configurationRevision).not.toBe(first.handoffSource?.configurationRevision);
      expect(disabled.handoffSource).toBeUndefined();
      expect(JSON.stringify(first.handoffSource)).not.toContain('synthetic-launch-argument');
    }finally{first.close();reopened.close();changed.close();disabled.close();}
  }finally{await rm(base,{recursive:true,force:true});}
});
