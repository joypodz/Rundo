import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime-app.ts';
import {SqliteRuntimeFollowups} from '../../packages/db/src/runtime-followups.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime-ledger.ts';

it('returns an immutable owner-scoped quote to the same run only after explicit follow-up approval',async()=>{
  const owner={tenant:'fixture',actor:'owner'},token='ba'.repeat(32),db=new DatabaseSync(':memory:');
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',
    hooks:{async bind(){return undefined;},onText(){}},readArtifact:async name=>({name,text:'fixture quotation'})});
  const ledger=new SqliteRuntimeLedger(db);
  // Use a real bounded in-memory ledger clock; the provider is never started.
  const followups=new SqliteRuntimeFollowups(db,ledger);
  const base='/v1/runtime/tasks';
  const request=(url:string,body:object)=>runtime.app.request(url,{method:'POST',
    headers:{authorization:'Bearer rundo-owner-'+token},body:JSON.stringify(body)});
  try{
    const create=()=>ledger.receive(owner,{channel:'web',installation:'runtime',thread:'direct',messageId:randomUUID(),text:'fixture'},'local-acp').task;
    const task=create(),peer=create();
    const route=base+'/'+task.id,artifacts=route+'/artifacts';
    const imported=await (await request(artifacts,{relativePath:'report.md'})).json() as {item:{id:string;sha256:string}};
    const {id:artifactId,sha256}=imported.item,id=randomUUID(),note={id,sha256,start:0,end:7,comment:'clarify fixture'};
    expect((await request(artifacts+'/'+artifactId+'/notes',note)).status).toBe(201);
    const suffix='/artifacts/'+artifactId+'/notes/'+id+'/followup',url=route+suffix;
    expect((await request(url,{sha256})).status).toBe(409);
    const approval=task.approval!;
    ledger.decideApproval(owner,task.id,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});
    expect(ledger.begin(owner,task.id)).toBe(true);ledger.attach(owner,task.id,'fixture-run');
    expect((await request(base+'/'+peer.id+suffix,{sha256})).status).toBe(404);
    expect((await request(url,{sha256:'0'.repeat(64)})).status).toBe(404);
    const created=await request(url,{sha256});expect(created.status).toBe(201);
    const initial=await created.json() as {item:{id:string;digest:string;mode:string;state:string;text:string}};
    expect(initial.item).toMatchObject({mode:'queue',state:'pending',text:expect.stringContaining('clarify fixture')});
    expect((await request(url,{sha256})).status).toBe(200);
    expect(followups.claim(owner,task.id,'fixture-run')).toBeUndefined();
    expect((await request(route+'/followups/'+initial.item.id+'/approval',{digest:initial.item.digest,decision:'approve'})).status).toBe(200);
    expect(followups.claim(owner,task.id,'replacement')).toBeUndefined();
    expect(followups.claim(owner,task.id,'fixture-run')).toMatchObject({id:initial.item.id,text:initial.item.text});
    expect(followups.claim(owner,task.id,'fixture-run')).toBeUndefined();
  }finally{await runtime.close();db.close();}
});
