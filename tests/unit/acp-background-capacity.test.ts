import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {setImmediate as settle} from 'node:timers/promises';
import {beforeEach,expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime-app.ts';
import {AcpLocalAgentDriver} from '../../packages/agent-drivers/src/node/index.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime-ledger.ts';

const {turn}=vi.hoisted(()=>({turn:vi.fn()}));
vi.mock('../../packages/agent-drivers/src/node/acp-session.ts',async importOriginal=>({
  ...await importOriginal<typeof import('../../packages/agent-drivers/src/node/acp-session.ts')>(),
  runApprovedAcpTurn:turn,
}));
type Turn=typeof import('../../packages/agent-drivers/src/node/acp-session.ts')['runApprovedAcpTurn'];
const owner={tenant:'fixture',actor:'owner'},root='/fixture/workspace';
const agent={executable:'/fixture/agent',cwd:root,args:[]},grant={owner:owner.actor,workspace:'fixture',root};
const result={state:'succeeded',summary:'verified fixture'} as const;
const reply={messageId:'fixture-message',text:'fixture output'};
beforeEach(()=>{
  turn.mockReset();
  turn.mockImplementation(async(...args:Parameters<Turn>)=>{
    // Replace only the stdio boundary; the real approval and persistence code stays wired.
    args[6]?.(reply.messageId);
    args[4](reply);
    return {foregroundEnded:true,stopReason:'end_turn',evidence:{backgroundClear:true,assistantTextSeen:true}};
  });
});

it('keeps the production SQLite worker accepting approved tasks past 256 verified completions',async()=>{
  const db=new DatabaseSync(':memory:'),ownerToken='a5'.repeat(32);
  const runtime=createRuntimeApp({db,owner,ownerToken,driverId:'local-acp',hooks:{
    async bind(){return {agent,grant,current:()=>true};},onText(){},async reconcileResult(){return result;},
  }});
  const ledger=new SqliteRuntimeLedger(db);
  const base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+ownerToken,'content-type':'application/json'};
  const request=(body:object)=>runtime.app.request(base,{method:'POST',headers,body:JSON.stringify(body)});
  const first={messageId:randomUUID(),text:'first synthetic job'};
  let firstTaskId='';
  try{
    for(let n=0;n<265;n++){
      const body=n===0?first:{messageId:randomUUID(),text:'synthetic job '+n};
      const response=await request(body);
      expect(response.status).toBe(201);
      const {task}=await response.json() as {task:{id:string;approval:{id:string;actionDigest:string}}};
      if(n===0)firstTaskId=task.id;
      const approval=await runtime.app.request(base+'/'+task.id+'/approval',{method:'POST',headers,body:JSON.stringify({
        approvalId:task.approval.id,actionDigest:task.approval.actionDigest,decision:'approve',
      })});
      expect(approval.status).toBe(200);
      await runtime.pump();await settle();await runtime.pump();
      expect(ledger.get(owner,task.id)?.state).toBe('succeeded');
    }
    const replay=await request(first);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({task:{id:firstTaskId,state:'succeeded'},duplicate:true});
    expect(ledger.readOutput(owner,firstTaskId,0)).toEqual([{seq:1,...reply}]);
    await runtime.pump();
    expect(turn).toHaveBeenCalledTimes(265);
  }finally{await runtime.close();db.close();}
},15_000);

it('bounds the terminal cache but does not move uncommitted terminal signals out of the unresolved budget',async()=>{
  const saved=new Set<string>(),initial=new Map<string,string>();
  const driver=new AcpLocalAgentDriver({
    async resolve(request){
      if(saved.has(request.runId))return;
      return {agent,grant,authorize:()=>true};
    },
    text(){},
    async reconcileResult(){return result;},
    async finalReceipt(request){
      if(request.runId.startsWith('uncertain-'))throw Error('fixture rolled-back receipt');
      saved.add(request.runId);
    },
  });
  const input=(id:string)=>({runId:id,idempotencyKey:id+':start',prompt:'synthetic job'});
  try{
    for(let n=0;n<35;n++){
      const id='done-'+n,{externalId}=await driver.start(input(id),owner);
      initial.set(id,externalId);
      await settle();
    }
    expect(driver.localHandles()).toEqual([]);
    // Recent observations remain idempotent; older durable attempts require the storage grant.
    const recent=await driver.start(input('done-34'),owner);
    expect(recent.externalId).toBe(initial.get('done-34'));
    expect(await driver.getStatus(recent.externalId)).toEqual(result);
    await expect(driver.getStatus(initial.get('done-0')!)).rejects.toThrow(/未确认/);
    await expect(driver.start(input('done-0'),owner)).rejects.toThrow(/不自动重试/);
    expect(turn).toHaveBeenCalledTimes(35);
    // 255 uncommitted runs plus the deliberately rejected replay fill the safety budget.
    for(let n=0;n<255;n++){
      const old=await driver.start(input('uncertain-'+n),owner);
      await settle();
      await expect(driver.getStatus(old.externalId)).rejects.toThrow(/未确认/);
    }
    expect(driver.acceptsNewRun).toBe(false);
    await expect(driver.start(input('do-not-start'),owner)).rejects.toThrow(/不自动重试/);
    await expect(driver.start(input('uncertain-0'),owner)).rejects.toThrow(/不自动重试/);
    expect(turn).toHaveBeenCalledTimes(290);
  }finally{await driver.close();}
});
