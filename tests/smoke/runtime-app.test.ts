import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';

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

it('does not grant an ACP read until the owner approves that exact live ticket',async()=>{
  const db=new DatabaseSync(':memory:');
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-owner-read-')));
  const file=join(root,'approval.txt');
  await writeFile(file,'synthetic');
  const owner={tenant:'fixture',actor:'owner'},token='ab'.repeat(32);
  const executable=await realpath(process.execPath),peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',enableReadReview:true,
    hooks:{
      async bind(_actor,task){return {agent:{executable,cwd:root,args:[peer,'permission',task.id+':start']},
        grant:{owner:owner.actor,workspace:'runtime-fixture',root},current:()=>true};},
      onText(){},
      async reconcileResult(_task,evidence){
        if(evidence.stopReason==='end_turn')return {state:'succeeded',summary:'fixture read granted'};
      },
    }});
  const source='/v1/runtime/tasks';
  const request=(url:string,body?:object,authorization='Bearer rundo-owner-'+token)=>runtime.app.request(url,{
    method:body?'POST':'GET',headers:{authorization,'content-type':'application/json'},body:body?JSON.stringify(body):undefined,
  });
  try{
    const response=await request(source,{messageId:randomUUID(),text:'synthetic approved text'});
    const {task}=await response.json() as {task:{id:string;approval:{id:string;actionDigest:string}}};
    const route=source+'/'+task.id;
    const endpoint=route+'/read-approval';
    expect((await request(endpoint)).status).toBe(404);
    await request(route+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'});
    await runtime.pump();
    const ticket=await vi.waitFor(async()=>{
      const pending=await request(endpoint);
      expect(pending.status).toBe(200);
      return (await pending.json() as {ticket:{id:string;kind:string;path:string}}).ticket;
    });
    expect(ticket).toMatchObject({kind:'read',path:file});
    expect((await request(endpoint,{id:ticket.id,decision:'approve'},'Bearer '+token)).status).toBe(401);
    expect((await request(endpoint,{id:randomUUID(),decision:'approve'})).status).toBe(409);
    expect((await request(endpoint,{id:ticket.id,decision:'approve'})).status).toBe(200);
    expect((await request(endpoint,{id:ticket.id,decision:'approve'})).status).not.toBe(200);
    await vi.waitFor(async()=>{
      await runtime.pump();
      expect(await (await request(route)).json()).toMatchObject({task:{state:'succeeded'}});
    });
  }finally{await runtime.close();db.close();await rm(root,{recursive:true,force:true});}
});
