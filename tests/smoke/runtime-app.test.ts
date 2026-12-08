import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime-app.ts';

it('separates owner credentials from device leases and pumps only approved work',async()=>{
  const db=new DatabaseSync(':memory:');
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-runtime-app-')));
  const owner={tenant:'fixture',actor:'owner'},token='ab'.repeat(32);
  const executable=await realpath(process.execPath);
  const peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const bind=vi.fn(async(_actor,task)=>({agent:{executable,cwd:root,args:[peer,'ready',task.id+':start']},
    grant:{owner:owner.actor,workspace:'runtime-fixture',root},current:()=>true}));
  const onText=vi.fn();
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',
    hooks:{bind,onText,reconcileResult:async()=>({state:'succeeded',summary:'synthetic verified observation'})}});
  const path='/v1/runtime/tasks';
  const request=(url:string,body?:object,authorization='Bearer rundo-owner-'+token)=>runtime.app.request(url,{
    method:body?'POST':'GET',headers:{authorization,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,
  });
  try{
    expect((await request(path,{messageId:randomUUID(),text:'fixture'},'Bearer '+token)).status).toBe(401);
    expect((await request('/api/tunnel/stream')).status).toBe(404);
    const created=await request(path,{messageId:randomUUID(),text:'synthetic approved text'});
    expect(created.status).toBe(201);
    const {task}=await created.json() as {task:{id:string;approval:{id:string;actionDigest:string}}};
    expect(await runtime.pump()).toBe(0);
    expect(bind).not.toHaveBeenCalled();
    const approval=await request(path+'/'+task.id+'/approval',{
      approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve',
    });
    expect(approval.status).toBe(200);
    const active=runtime.pump();
    expect(runtime.pump()).toBe(active);
    expect(await active).toBe(1);
    await vi.waitFor(async()=>{
      await runtime.pump();
      expect(await (await request(path+'/'+task.id)).json()).toMatchObject({task:{state:'succeeded'}});
    });
    expect(bind).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledTimes(1);
    const output=path+'/'+task.id+'/output';
    const authorized=await request(output);
    expect(authorized.headers.get('cache-control')).toBe('no-store');
    expect(await authorized.json()).toEqual({chunks:[{seq:1,messageId:'fixture-agent',text:'fixture output'}],nextAfter:1});
    expect(await (await request(output+'?after=1')).json()).toEqual({chunks:[],nextAfter:1});
    expect((await request(output+'?after=129')).status).toBe(400);
    expect((await request(output,undefined,'Bearer '+token)).status).toBe(401);
    await runtime.close();
    expect(await runtime.pump()).toBe(0);
    expect((await request('/healthz')).status).toBe(503);
  }finally{await runtime.close();db.close();await rm(root,{recursive:true,force:true});}
});
