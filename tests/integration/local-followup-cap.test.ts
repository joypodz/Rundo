import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {startLocalRuntime} from '../../apps/server/src/runtime/local.ts';
import {initLocalToken,readLocalToken} from '../../packages/protocol/src/local/token.ts';

const peer=fileURLToPath(new URL('../helpers/acp-followup-cap-peer.mjs',import.meta.url));
it.skipIf(!['linux','darwin'].includes(process.platform)).each([
  {max:0,mode:'normal'},{max:1,mode:'normal'},{max:1,mode:'lost-insertion-receipt'},{max:1,mode:'open-tool'},
])('enforces $max additional approved prompt(s) with $mode through the enrolled production HTTP/stdio path',async({max,mode})=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-follow-cap-'))),home=join(root,'home'),workspace=join(root,'work');
  let listener:Awaited<ReturnType<typeof startLocalRuntime>>|undefined,db:DatabaseSync|undefined;
  try{
    await mkdir(workspace);await initLocalToken(home);
    const token=await readLocalToken(home);
    const config={directory:home,owner:'owner',tenant:'fixture',port:0,agent:{workspace:'default',root:workspace,
      executable:await realpath(process.execPath),args:[peer,root,mode],maxFollowupTurns:max,handoffExitProof:true}};
    for(const n of [-1,1.5,9])await expect(startLocalRuntime({...config,agent:{...config.agent,maxFollowupTurns:n}})).rejects.toThrow();
    listener=await startLocalRuntime(config);
    db=new DatabaseSync(join(home,'runtime.sqlite'),{readOnly:true});
    const request=(path:string,body?:object)=>fetch(listener!.url+'/v1/runtime/tasks'+path,{
      method:body?'POST':'GET',headers:{authorization:'Bearer rundo-owner-'+token,'content-type':'application/json'},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(5000)});
    const input={messageId:randomUUID(),text:'source'};
    // HTTP callers cannot alter the enrolled cap.
    expect((await request('',{...input,maxFollowupTurns:8})).status).toBe(400);
    const {task}=await (await request('',input)).json(),path='/'+task.id,endpoint=path+'/followups';
    const list=async()=>await (await request(endpoint)).json();
    const get=async()=>await (await request(path)).json();
    const open=async(text:string,mode='queue')=>request(endpoint,{requestId:randomUUID(),mode,text});
    const finish=(n:number)=>writeFile(join(root,'finish-'+n),'release');
    const observed=async()=>(await readFile(join(root,'observed'),'utf8')).trim().split('\n');
    const retired=()=>db!.prepare('SELECT COUNT(*) AS n FROM runtime_acp_retirements WHERE task_id=?').get(task.id)?.n;
    await request(path+'/approval',{approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve'});
    await vi.waitFor(async()=>expect(await get()).toMatchObject({task:{state:'running'}}),{timeout:4000});
    expect(await list()).toMatchObject({items:[],turnLimit:{maximum:max,confirmed:0,uncertain:false}});
    expect(retired()).toBe(0);
    if(!max){
      expect((await open('must not cancel','steer')).status).toBe(409);
      expect(await observed()).toEqual(['prompt:source']);
      expect((await get()).task.state).toBe('running');
      await finish(1);
    }else{
      const create=async(text:string)=>{
        const r=await open(text);expect(r.status).toBe(201);const {item}=await r.json();
        expect((await request(endpoint+'/'+item.id+'/approval',{digest:item.digest,decision:'approve'})).status).toBe(200);
        return item;
      };
      const first=await create('first approved'),extra=await create('another approved');
      expect(await observed()).toEqual(['prompt:source']);
      await finish(1);
      if(mode==='open-tool'){
        await vi.waitFor(async()=>expect(await list()).toMatchObject({items:[{state:'uncertain'},{state:'approved'}],
          turnLimit:{maximum:1,confirmed:0}}),{timeout:4000});
        expect(await observed()).toEqual(['prompt:source']);
        expect((await get()).task.state).not.toBe('succeeded');expect(retired()).toBe(0);return;
      }
      const lost=mode==='lost-insertion-receipt';
      let released=false;
      await vi.waitFor(async()=>{
        const status=await list();
        expect(status).toMatchObject({
          items:[{id:first.id,state:lost?expect.stringMatching(/^(claimed|uncertain)$/):'inserted'},{id:extra.id,state:lost?'approved':'limit_reached'}],
          turnLimit:{maximum:1,confirmed:lost?0:1,uncertain:lost}});
        if(lost&&!released){
          // An in-flight claim blocks any extra prompt. It does not prove
          // the peer recorded the first one yet. Exercise that gap explicitly.
          expect(status.items[0].state).toBe('claimed');
          expect(await observed()).toEqual(['prompt:source']);
          await writeFile(join(root,'allow-observation'),'continue');
          released=true;
        }
        expect(await observed()).toEqual(['prompt:source','prompt:first approved']);
      },{timeout:5000});
      expect(retired()).toBe(0);
      expect((await get()).task.state).not.toBe('succeeded');
      if(lost){
        // A disconnected pending RPC may remain claimed until transport shutdown. Neither
        // a claim nor an uncertain insertion is reusable or evidence of termination.
        await listener.close();listener=undefined;
        const persisted=db.prepare("SELECT state,inserted_id FROM runtime_followups WHERE id=?").get(first.id);
        expect(persisted).toMatchObject({state:'uncertain',inserted_id:null});
        expect(retired()).toBe(0);expect(await observed()).toEqual(['prompt:source','prompt:first approved']);
        return;
      }
      expect((await open('late steer','steer')).status).toBe(409);
      expect((await request(endpoint+'/'+extra.id+'/approval',{digest:extra.digest,decision:'approve'})).status).toBe(409);
      await finish(2);
    }
    await vi.waitFor(async()=>{
      expect((await get()).task.state).toBe('succeeded');
      expect(retired()).toBe(1); // Natural end-turn, no background work, and independently observed process-group exit.
    },{timeout:5000});
    expect(await observed()).toEqual(max?['prompt:source','prompt:first approved']:['prompt:source']);
  }finally{db?.close();await listener?.close();await rm(root,{recursive:true,force:true});}
},15_000);
