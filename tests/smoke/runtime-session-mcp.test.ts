import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime/app.ts';
import {listenRuntimeLoopback} from '../../apps/server/src/runtime/loopback.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {createRuntimeSessionMcp} from '../../apps/server/src/session/mcp.ts';

const owner={tenant:'fixture',actor:'owner'},prompt='synthetic instruction';
const event={channel:'web' as const,installation:'runtime',thread:'direct',messageId:'fixture',text:prompt};
const endpoint='/v1/runtime/session-mcp';

it('uses a per-session capability, issues children with separate approval and revokes on cancellation',async()=>{
  const db=new DatabaseSync(':memory:');
  const ledger=new SqliteRuntimeLedger(db,()=>1000),mcp=createRuntimeSessionMcp(ledger);
  let bearer='';
  const rpc=(method:string,params:unknown={},notification=false,token=bearer)=>
    mcp.app.request(endpoint,{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',...(notification?{}:{id:1}),method,params}),
    });
  const start=(task:ReturnType<SqliteRuntimeLedger['receive']>['task'])=>{
    const ack=task.approval!;
    ledger.decideApproval(owner,task.id,{approvalId:ack.id,actionDigest:ack.actionDigest,decision:'approve'});
    expect(ledger.begin(owner,task.id)).toBe(true);
  };
  try{
    const direct=ledger.receive(owner,event,'local-acp').task;
    start(direct);
    expect(mcp.bind(owner,direct.id,'http://127.0.0.1:12345')).toBeUndefined();
    const orch=ledger.receive(owner,{...event,messageId:'orch'},'local-acp',900_000,{mode:'orchestrate',workspace:'workspace'}).task;
    start(orch);
    expect(mcp.bind(owner,orch.id,'https://example.test')).toBeUndefined();
    expect(mcp.bind({...owner,actor:'other'},orch.id,'http://127.0.0.1:12345')).toBeUndefined();
    const binding=mcp.bind(owner,orch.id,'http://127.0.0.1:12345')!;
    expect(binding.ready()).toBe(false);
    bearer=binding.descriptor.bearer;
    expect(bearer).toMatch(/^rundo-session-[a-f0-9]{64}$/);
    expect((await rpc('initialize',{},false,'rundo-owner-'+'ab'.repeat(32))).status).toBe(401);
    const init=await (await rpc('initialize',{protocolVersion:'2025-06-18',clientInfo:{name:'fixture',version:'1'},capabilities:{}})).json();
    expect(init).toMatchObject({result:{protocolVersion:'2025-06-18'}});
    expect((await rpc('notifications/initialized',{},true)).status).toBe(202);
    expect(binding.ready()).toBe(false);
    const listed=await (await rpc('tools/list')).json();
    expect(binding.ready()).toBe(true);
    expect(listed).toMatchObject({result:{tools:expect.arrayContaining([{name:'session_spawn',description:expect.any(String),inputSchema:expect.any(Object)}])}});
    const args={name:'session_spawn',arguments:{requestId:randomUUID(),prompt:'synthetic child'}};
    expect(await (await rpc('tools/call',args)).json()).toMatchObject({error:{code:-32004}});
    ledger.attach(owner,orch.id,'parent-execution');
    const made=await (await rpc('tools/call',args)).json() as {result:{content:Array<{text:string}>}};
    const child=JSON.parse(made.result.content[0].text);
    expect(child.state).toBe('queued');
    expect(ledger.get(owner,child.id)?.approval?.state).toBe('pending');
    expect(ledger.begin(owner,child.id)).toBe(false);
    const cross=await (await rpc('tools/call',{name:'session_await',arguments:{ids:[direct.id],seconds:1}})).json();
    expect(cross).toMatchObject({error:{code:-32004}});
    const seeing=rpc('tools/call',{name:'session_await',arguments:{ids:[child.id],seconds:1}});
    ledger.flagCancel(owner,child.id);
    const settled=await (await seeing).json() as {result:{content:Array<{text:string}>}};
    expect(JSON.parse(settled.result.content[0].text)).toEqual({tasks:[{id:child.id,state:'cancelled'}],terminal:true});
    const foreign=await (await rpc('tools/call',{name:'session_read',arguments:{id:direct.id}})).json();
    expect(foreign).toMatchObject({error:{code:-32004}});
    ledger.flagCancel(owner,orch.id);
    expect(binding.ready()).toBe(false);
    expect((await rpc('tools/list')).status).toBe(401);
    expect(ledger.get(owner,child.id)?.state).toBe('cancelled');
    binding.close();
  }finally{mcp.close();db.close();}
});

it('injects the ephemeral MCP endpoint into a real SDK session only for an approved orchestration run',async()=>{
  const db=new DatabaseSync(':memory:');
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-mcp-live-proof-')));
  const executable=await realpath(process.execPath);
  const peer=fileURLToPath(new URL('../helpers/acp-v2-runtime-mcp-peer.mjs',import.meta.url));
  const ownerToken='01'.repeat(32);
  const ledger=new SqliteRuntimeLedger(db);
  const output=vi.fn();
  const runtime=createRuntimeApp({db,owner,ownerToken,driverId:'local-acp',orchestration:{workspace:'workspace'},hooks:{
    async bind(){return {agent:{executable,cwd:root,args:[peer]},grant:{owner:owner.actor,workspace:'workspace',root},current:()=>true};},
    onText:output,
  }});
  let server:Awaited<ReturnType<typeof listenRuntimeLoopback>>|undefined;
  try{
    server=await listenRuntimeLoopback(runtime);
    const request=(path:string,body:object)=>fetch(server!.url+path,{method:'POST',headers:{
      authorization:'Bearer rundo-owner-'+ownerToken,'content-type':'application/json'},body:JSON.stringify(body)});
    const {task}=await (await request('/v1/runtime/tasks',{messageId:randomUUID(),text:'synthetic orchestration',mode:'orchestrate'})).json() as {
      task:{id:string;approval:{id:string;actionDigest:string}}
    };
    expect((await request('/v1/runtime/tasks/'+task.id+'/approval',{approvalId:task.approval.id,
      actionDigest:task.approval.actionDigest,decision:'approve'})).status).toBe(200);
    await vi.waitFor(()=>expect(output).toHaveBeenCalledOnce(),{timeout:2500});
    const childId=output.mock.calls[0][0].text as string;
    expect(ledger.get(owner,childId)).toMatchObject({state:'queued',approval:{state:'pending'}});
    expect(ledger.sessionNode(owner,childId)).toMatchObject({rootId:task.id,parentId:task.id,workspace:'workspace',depth:1});
  }finally{
    if(server)await server.close();else await runtime.close();
    db.close();await rm(root,{recursive:true,force:true});
  }
});
