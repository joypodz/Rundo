import {mkdtemp,realpath,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime-ledger.ts';
import {createLocalAcpWorker} from '../../apps/server/src/local-acp-worker.ts';
import {makeRuntimeTaskRoutes} from '../../apps/server/src/runtime-task-routes.ts';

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
    const input={messageId:randomUUID(),text:'synthetic approved text'};
    expect((await request(source,input,'None')).status).toBe(401);
    const added=await request(source,input);
    expect(added.status).toBe(201);
    const {task}=await added.json() as {task:{id:string;approval:{id:string;actionDigest:string}}};
    expect(JSON.stringify(task)).not.toContain(input.text);
    expect((await request(source,input)).status).toBe(200);
    const taskPath=source+'/'+task.id;
    expect((await request(taskPath,undefined,'Fixture other')).status).toBe(404);
    expect((await worker.tick(who,task.id))?.state).toBe('queued');
    expect(bind).not.toHaveBeenCalled();
    const approval={approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'};
    expect((await request(taskPath+'/approval',approval,'Fixture other')).status).toBe(404);
    expect((await request(taskPath+'/approval',{...approval,actionDigest:'0'.repeat(64)})).status).toBe(409);
    expect((await request(taskPath+'/approval',approval)).status).toBe(200);
    expect((await worker.tick(who,task.id))?.state).toBe('running');
    await vi.waitFor(()=>expect(onText).toHaveBeenCalledTimes(1));
    expect(bind).toHaveBeenCalledTimes(1);
  }finally{await close();connection.close();await rm(root,{recursive:true,force:true});}
});
