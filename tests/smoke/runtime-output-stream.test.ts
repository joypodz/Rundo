import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';

it('streams owner-scoped attached output, resumes by exact sequence and cleans disconnected subscriptions',async()=>{
  const db=new DatabaseSync(':memory:'),owner={tenant:'fixture',actor:'owner'},token='ef'.repeat(32);
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',hooks:{async bind(){return undefined;},onText(){}}});
  const ledger=new SqliteRuntimeLedger(db);
  const body=(actor:typeof owner)=>ledger.receive(actor,{channel:'web',installation:'runtime',thread:'direct',
    messageId:randomUUID(),text:'fixture'},'local-acp').task;
  const task=body(owner),other=body({...owner,actor:'other'}),base='/v1/runtime/tasks/';
  const uri=base+task.id+'/output-stream',headers={authorization:'Bearer rundo-owner-'+token};
  const get=(url=uri,additional:Record<string,string>={})=>runtime.app.request(url,{headers:{...headers,...additional}});
  const readers:ReadableStreamDefaultReader<Uint8Array>[]=[];
  try{
    expect((await runtime.app.request(uri)).status).toBe(401);
    expect((await get(base+other.id+'/output-stream')).status).toBe(404);
    expect((await get(uri+'?after=-1')).status).toBe(400);
    const approval=task.approval!;
    ledger.decideApproval(owner,task.id,{approvalId:approval.id,actionDigest:approval.actionDigest,decision:'approve'});
    ledger.begin(owner,task.id);
    ledger.appendOutput(owner,task.id,'never-attached','one','hidden fixture');
    ledger.attach(owner,task.id,'attached');
    ledger.appendOutput(owner,task.id,'attached','two','trusted\nline');
    for(let i=0;i<4;i++){
      const stream=await get();
      expect(stream.headers.get('content-type')).toContain('text/event-stream');
      readers.push(stream.body!.getReader());
    }
    expect((await get()).status).toBe(429);
    const packet=await readers[0]!.read();
    const data=new TextDecoder().decode(packet.value);
    expect(data).toContain('id: 2\nevent: output\ndata:');
    expect(data).toContain('trusted\\nline');
    expect(data).not.toContain('hidden fixture');
    await readers.pop()!.cancel();
    const resumed=await get(uri,{'last-event-id':'2'}),reader=resumed.body!.getReader();
    readers.push(reader);
    ledger.appendOutput(owner,task.id,'attached','three','continued');
    const next=new TextDecoder().decode((await reader.read()).value);
    expect(next).toContain('id: 3');
    expect(next).toContain('continued');
    expect(next).not.toContain('trusted');
    ledger.finish(owner,task.id,'attached',{state:'succeeded',summary:'fixture confirmed'});
    expect((await reader.read()).done).toBe(true);
  }finally{await Promise.all(readers.map(reader=>reader.cancel().catch(()=>{})));await runtime.close();db.close();}
});
