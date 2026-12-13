import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime/ledger.ts';
import {createLocalAcpWorker} from '../../apps/server/src/runtime/local-acp-worker.ts';
import {makeRuntimeTaskRoutes} from '../../apps/server/src/gateway/task-routes.ts';

it('admits actual app requests and executes only the owning approval via synthetic ACP',async()=>{
  const connection=new DatabaseSync(':memory:'),db=new SqliteRuntimeLedger(connection),who={tenant:'fixture',actor:'owner'},driverId='local-acp';
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-runtime-task-')));
  const executable=await realpath(process.execPath),peer=fileURLToPath(new URL('../helpers/acp-v2-session-peer.mjs',import.meta.url));
  const bind=vi.fn(async(_actor,task)=>({agent:{executable,cwd:root,args:[peer,'ready',task.id+':start']},
    grant:{owner:who.actor,workspace:'runtime-fixture',root},current:()=>true}));
  const onText=vi.fn();
  const {worker,close}=createLocalAcpWorker(db,driverId,{bind,onText});
  const app=makeRuntimeTaskRoutes({driverId,ledger:db,async authenticate(request){
    const auth=request.headers.get('authorization');
    return auth==='Fixture owner'?who:auth==='Fixture other'?{...who,actor:'other'}:undefined;
  }});
  const request=(path:string,body?:object,authorization='Fixture owner')=>app.request(path,{
    method:body===undefined?'GET':'POST',headers:{authorization,'content-type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const source='/v1/runtime/tasks';
  try{
    expect((await request(source+'/features',undefined,'None')).status).toBe(401);
    expect(await (await request(source+'/features')).json()).toMatchObject({
      operatorSettings:{driver:'local-acp',deviceTunnel:false,readReview:false,channels:[]},
    });
    const input={messageId:randomUUID(),text:'synthetic approved text'};
    expect((await request(source,input,'None')).status).toBe(401);
    const added=await request(source,input);
    expect(added.status).toBe(201);
    const {task}=await added.json() as {task:{id:string;approval:{id:string;actionDigest:string}}};
    expect(JSON.stringify(task)).not.toContain(input.text);
    expect((await request(source,input)).status).toBe(200);
    const receipt=(key:string)=>source+'/submission-receipt?messageId='+key;
    expect(await (await request(receipt(input.messageId))).json()).toEqual({taskId:task.id});
    expect((await request(receipt(input.messageId),undefined,'Fixture other')).status).toBe(404);
    expect((await request(receipt(input.messageId),undefined,'None')).status).toBe(401);
    expect((await request(receipt(randomUUID()))).status).toBe(404);
    expect((await request(receipt('untrusted'))).status).toBe(400);
    const foreignMessageId=randomUUID();
    db.receive(who,{channel:'web',installation:'runtime',thread:'non-direct',messageId:foreignMessageId,text:input.text},driverId);
    expect((await request(receipt(foreignMessageId))).status).toBe(404);
    const taskPath=source+'/'+task.id;
    expect((await request(taskPath,undefined,'Fixture other')).status).toBe(404);
    expect((await request(taskPath,undefined,'None')).status).toBe(401);
    const review=await request(taskPath);
    expect(review.headers.get('cache-control')).toBe('no-store');
    expect(await review.json()).toMatchObject({task:{promptReview:{text:input.text,actionDigest:task.approval.actionDigest}}});
    expect((await worker.tick(who,task.id))?.state).toBe('queued');
    expect(bind).not.toHaveBeenCalled();
    const approval={approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'};
    expect((await request(taskPath+'/approval',approval,'Fixture other')).status).toBe(404);
    expect((await request(taskPath+'/approval',{...approval,actionDigest:'0'.repeat(64)})).status).toBe(409);
    const approved=await request(taskPath+'/approval',approval);
    expect(approved.status).toBe(200);
    expect(await approved.text()).not.toContain(input.text);
    expect(await (await request(taskPath)).text()).not.toContain(input.text);
    expect((await worker.tick(who,task.id))?.state).toBe('running');
    await vi.waitFor(()=>expect(onText).toHaveBeenCalledTimes(1));
    expect(bind).toHaveBeenCalledTimes(1);
  }finally{await close();connection.close();await rm(root,{recursive:true,force:true});}
});

it('serves a metadata-only attention inbox ordered by action and scoped to the current owner',async()=>{
  const db=new DatabaseSync(':memory:');
  try{
    const ledger=new SqliteRuntimeLedger(db,()=>1000),owner={tenant:'fixture',actor:'owner'},other={...owner,actor:'other'};
    const base='/v1/runtime/tasks';
    const app=makeRuntimeTaskRoutes({driverId:'local',ledger,async authenticate(req){
      if(req.headers.get('authorization')==='Bearer owner')return owner;
      if(req.headers.get('authorization')==='Bearer another')return other;
    }});
    const event={channel:'web' as const,installation:'runtime',thread:'direct',messageId:'pending',text:'private prompt not in inbox'};
    const pending=ledger.receive(owner,event,'local').task;
    const active=ledger.receive(owner,{...event,messageId:'running'},'local').task;
    ledger.decideApproval(owner,active.id,{approvalId:active.approval!.id,actionDigest:active.approval!.actionDigest,decision:'approve'});
    ledger.begin(owner,active.id);ledger.attach(owner,active.id,'private handle');
    const history=ledger.receive(owner,{...event,messageId:'completed'},'local').task;
    ledger.flagCancel(owner,history.id);
    ledger.receive(other,{...event,messageId:'foreign'},'local');
    ledger.receive(owner,{...event,messageId:'other-driver'},'different');
    const response=await app.request(base,{headers:{authorization:'Bearer owner'}});
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const text=await response.text();
    expect(text).not.toMatch(/private prompt|private handle|actionDigest/);
    expect(JSON.parse(text)).toMatchObject({items:[
      {id:pending.id,lane:'attention',attention:'task'},
      {id:active.id,lane:'running',attention:null},
      {id:history.id,lane:'history',attention:null},
    ]});
    expect(JSON.parse(text).items).toHaveLength(3);
    expect((await app.request(base)).status).toBe(401);
  }finally{db.close();}
});

it('filters the Web inbox before limiting and keeps a pending plan visible after start approval',async()=>{
  const db=new DatabaseSync(':memory:'),who={tenant:'tenant',actor:'owner'};
  const driver='local-acp',base='/v1/runtime/tasks';
  try{
    const ledger=new SqliteRuntimeLedger(db,()=>1000);
    const app=makeRuntimeTaskRoutes({driverId:driver,ledger,plans:ledger,externalSources:{slack:'T01'},
      async authenticate(){return who;}});
    const get=async(suffix:string)=>(await app.request(base+suffix)).json();
    const web=ledger.receive(who,{channel:'web',installation:'runtime',thread:'direct',messageId:randomUUID(),
      text:'web plan'},driver,900_000,{workspace:'demo',mode:'orchestrate'}).task;
    const plan=ledger.savePlan(who,web.id,0,[{id:randomUUID(),text:'private step',enabled:true}])!;
    for(let n=0;n<80;n++)ledger.receive(who,{channel:'slack',installation:'T01',thread:'other',
      messageId:randomUUID(),text:'private external thread'},driver,950_000);
    const mixed=await get('');
    expect(mixed.items).toHaveLength(40);
    expect(mixed.items.every((item:{source?:string})=>item.source==='slack')).toBe(true);
    const chat=()=>get('?view=chat');
    expect(await chat()).toMatchObject({items:[{id:web.id,lane:'attention',attention:'task'}]});
    ledger.decideApproval(who,web.id,{decision:'approve',approvalId:web.approval!.id,actionDigest:web.approval!.actionDigest});
    expect(await chat()).toMatchObject({items:[{id:web.id,lane:'attention',attention:'plan'}]});
    const waiting=await get('/'+web.id);
    expect(waiting.task.planPending).toBe(true);
    expect(JSON.stringify(waiting)).not.toContain('private step');
    ledger.confirmPlan(who,web.id,plan.revision,plan.digest);
    expect((await get('/'+web.id)).task).not.toHaveProperty('planPending');
    expect((await chat()).items).toContainEqual(expect.objectContaining({id:web.id,lane:'running',attention:null}));
  }finally{db.close();}
});

it('checks the reader again during SSE and scopes local previews to the original Web handle and current cursor',async()=>{
  const db=new DatabaseSync(':memory:'),ledger=new SqliteRuntimeLedger(db);
  const who={tenant:'fixture',actor:'owner'},driverId='local-acp',origin='http://127.0.0.1:12345';
  const preview=vi.fn(()=> '待确认');
  let valid=true;
  const app=makeRuntimeTaskRoutes({driverId,ledger,preview,authenticate:async()=>valid?who:undefined});
  const create=(thread:string)=>{
    const {task}=ledger.receive(who,{channel:'web',installation:'runtime',thread,messageId:randomUUID(),text:'synthetic'},driverId);
    const {id,actionDigest}=task.approval!;
    ledger.decideApproval(who,task.id,{approvalId:id,actionDigest,decision:'approve'});
    expect(ledger.begin(who,task.id)).toBe(true);
    ledger.attach(who,task.id,'local-'+task.id);
    ledger.appendOutput(who,task.id,'local-'+task.id,'m','已保存');
    return origin+'/v1/runtime/tasks/'+task.id;
  };
  try{
    const url=create('direct'),secondary=create('fixture-other');
    for(const [path,extra] of [[url,''],[secondary,'&preview=1'],[url.replace(origin,'https://example.invalid'),'&preview=1']] as const){
      const response=await app.request(path+'/output-stream?after=1'+extra);
      await response.body!.cancel();
    }
    expect(preview).not.toHaveBeenCalled();
    const stream=await app.request(url+'/output-stream?after=1&preview=1',{headers:{origin}});
    const reader=stream.body!.getReader();
    const frame=new TextDecoder().decode((await reader.read()).value);
    expect(frame).toBe('event: preview\ndata: {"after":1,"text":"待确认"}\n\n');
    const taskId=url.split('/').at(-1)!;
    expect(preview).toHaveBeenCalledWith(who,taskId,'local-'+taskId,1);
    expect(await (await app.request(url+'/output?after=1')).json()).toEqual({chunks:[],nextAfter:1});
    valid=false;
    expect((await reader.read()).done).toBe(true);
    expect(preview).toHaveBeenCalledOnce();
  }finally{db.close();}
});
