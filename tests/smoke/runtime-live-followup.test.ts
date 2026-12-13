import {randomUUID} from 'node:crypto';
import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';

it.each(['steer','queue'] as const)('approves and delivers %s on the attached production run only once',async mode=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-runtime-followup-')));
  const db=new DatabaseSync(':memory:');
  const executable=await realpath(process.execPath),peer=fileURLToPath(new URL('../helpers/acp-v2-live-followup-peer.mjs',import.meta.url));
  const owner={tenant:'fixture',actor:'owner'},ownerToken='ab'.repeat(32),output=vi.fn();
  const runtime=createRuntimeApp({db,owner,ownerToken,driverId:'local-acp',hooks:{
    async bind(){return {agent:{executable,cwd:root,args:[peer,mode]},grant:{owner:owner.actor,workspace:'workspace',root},current:()=>true};},
    onText:output,
    async reconcileResult(_task,evidence){if(evidence.stopReason==='end_turn')return {state:'succeeded',summary:'verified fixture'};},
  }});
  let server:Awaited<ReturnType<typeof listenRuntimeLoopback>>|undefined;
  try{
    server=await listenRuntimeLoopback(runtime);
    const base='/v1/runtime/tasks';
    const request=(url:string,body?:object,token=ownerToken)=>fetch(server!.url+url,{
      method:body?'POST':'GET',headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},
      body:body?JSON.stringify(body):undefined,
    });
    const {task}=await (await request(base,{messageId:randomUUID(),text:'first'})).json() as {
      task:{id:string;approval:{id:string;actionDigest:string}}
    };
    const route=base+'/'+task.id;
    await request(route+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'});
    await vi.waitFor(()=>expect(output).toHaveBeenCalledTimes(1));
    const data={requestId:randomUUID(),mode,text:'approved supplement'};
    const inserted=await request(route+'/followups',data);
    expect(inserted.status).toBe(201);
    const {item}=await inserted.json() as {item:{id:string;digest:string;state:string}};
    expect(item.state).toBe('pending');
    const lookup=route+'/followups?requestId=';
    expect((await request(lookup+'not-a-uuid')).status).toBe(400);
    expect((await request(lookup+data.requestId,undefined,'bc'.repeat(32))).status).toBe(401);
    expect(await (await request(lookup+randomUUID())).json()).toMatchObject({receipt:null,items:[{id:item.id}]});
    const match=await (await request(lookup+data.requestId)).json();
    expect(match).toMatchObject({receipt:item.id,items:[{id:item.id,state:'pending'}]});
    expect(JSON.stringify(match)).not.toContain(data.requestId);
    expect((await request(route+'/followups',data)).status).toBe(200);
    expect((await request(route+'/followups/'+item.id+'/approval',{digest:'00'.repeat(32),decision:'approve'})).status).toBe(409);
    expect(output).toHaveBeenCalledTimes(1);
    expect((await request(route+'/followups/'+item.id+'/approval',{digest:item.digest,decision:'approve'})).status).toBe(200);
    await vi.waitFor(()=>expect(output.mock.calls.map(([event])=>event.text)).toEqual(['first','second']),{timeout:3000});
    expect(await (await request(route+'/followups')).json()).toMatchObject({items:[{id:item.id,state:'inserted'}]});
    expect(await (await request(lookup+data.requestId)).json()).toMatchObject({receipt:item.id,items:[{id:item.id,state:'inserted'}]});
  }finally{
    if(server)await server.close();else await runtime.close();
    db.close();await rm(root,{recursive:true,force:true});
  }
});
