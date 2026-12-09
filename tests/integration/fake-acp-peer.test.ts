import {randomUUID} from 'node:crypto';
import {mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';

const entry=fileURLToPath(new URL('../helpers/acp-dev-peer.ts',import.meta.url));
type Task={id:string;state:string;approval:{id:string;actionDigest:string}};

it.each(['stream','approval','timeout'] as const)('exercises the %s fixture through native ACP stdio and Hono',async scenario=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-dev-peer-')));
  const owner={tenant:'fixture',actor:'owner'},token='ab'.repeat(32);
  const db=new DatabaseSync(':memory:');
  const executable=await realpath(process.execPath);
  const bind=vi.fn(async()=>({agent:{executable,cwd:root,args:[entry,scenario]},
    grant:{owner:owner.actor,workspace:'fixture',root},current:()=>true}));
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',
    enableReadReview:true,hooks:{bind,onText(){},
      async reconcileResult(_task,evidence){
        if(evidence.stopReason==='end_turn'&&evidence.evidence?.backgroundClear&&evidence.evidence.assistantTextSeen)return {state:'succeeded',summary:'fixture completed'};
        if(evidence.stopReason==='cancelled')return {state:'cancelled'};
      },
    }});
  const text='synthetic local developer prompt';
  const request=(path:string,body?:object)=>runtime.app.request(path,{
    method:body?'POST':'GET',headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},
    body:body?JSON.stringify(body):undefined,
  });
  try{
    if(scenario==='approval')await writeFile(join(root,'approval.txt'),'fixture only');
    const created=await request('/v1/runtime/tasks',{messageId:randomUUID(),text});
    expect(created.status).toBe(201);
    const {task}=await created.json() as {task:Task};
    const path='/v1/runtime/tasks/'+task.id;
    expect(await runtime.pump()).toBe(0);
    expect(bind).not.toHaveBeenCalled();
    expect((await request(path+'/approval',{approvalId:task.approval.id,
      actionDigest:task.approval.actionDigest,decision:'approve'})).status).toBe(200);
    await runtime.pump();
    if(scenario==='approval'){
      const ticket=await vi.waitFor(async()=>{
        const response=await request(path+'/read-approval');
        expect(response.status).toBe(200);
        return (await response.json() as {ticket:{id:string;path:string}}).ticket;
      },{timeout:2500});
      expect(ticket.path).toBe(join(root,'approval.txt'));
      expect((await request(path+'/read-approval',{id:ticket.id,decision:'approve'})).status).toBe(200);
    }else if(scenario==='timeout'){
      // Wait for the original ACP session to become cancellable, then stop via the real route.
      await vi.waitFor(async()=>{
        await runtime.pump();
        expect(await (await request(path+'/output')).json()).toMatchObject({chunks:[{text:'模拟等待中'}]});
      },{timeout:2500});
      expect((await request(path+'/cancel',{})).status).toBe(200);
    }
    await vi.waitFor(async()=>{
      await runtime.pump();
      expect(await (await request(path)).json()).toMatchObject({task:{state:scenario==='timeout'?'cancelled':'succeeded'}});
    },{timeout:3000});
    if(scenario==='stream'){
      const output=await request(path+'/output');
      expect(await output.json()).toMatchObject({chunks:[{text:'收到：'},{text}]});
    }
    if(scenario==='approval')expect(await (await request(path+'/output')).json()).toMatchObject({chunks:[{text:'模拟工具操作已批准'}]});
    expect(bind).toHaveBeenCalledTimes(1);
  }finally{
    try{await runtime.close();}finally{db.close();await rm(root,{recursive:true,force:true});}
  }
});
