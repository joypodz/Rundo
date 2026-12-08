import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {http,HttpResponse} from 'msw';
import {setupServer} from 'msw/node';
import {afterAll,beforeAll,expect,it,vi} from 'vitest';
import {createRuntimeApp} from '../../apps/server/src/runtime-app.ts';
import {SqliteRuntimeLedger} from '../../packages/db/src/runtime-ledger.ts';

const server=setupServer();
beforeAll(()=>server.listen({onUnhandledFrame:'error'}));
afterAll(()=>server.close());

it('sends only a single, explicitly requested status to the signed original topic and fences uncertain delivery',async()=>{
  const owner={tenant:'fixture',actor:'owner'},token='af'.repeat(32),db=new DatabaseSync(':memory:');
  const telegram={installation:'operator-binding',user:'1855',chat:'-200022',topic:'40',bot:'samplebot',
    webhookSecret:'synthetic_received_token_only',statusToken:'12345678:synthetic_bearer_never_live'};
  const runtime=createRuntimeApp({db,owner,ownerToken:token,driverId:'local-acp',telegram,hooks:{async bind(){return undefined;},onText(){}}});
  const ledger=new SqliteRuntimeLedger(db),base='/v1/runtime/tasks',headers={authorization:'Bearer rundo-owner-'+token};
  const observed=vi.fn(),command='/rundo@samplebot';
  let wrongThread=false;
  server.use(http.post('https://api.telegram.org/bot'+telegram.statusToken+'/sendMessage',async({request})=>{
    observed(await request.json());
    return HttpResponse.json({ok:true,result:{message_id:328,chat:{id:-200022},
      message_thread_id:wrongThread?41:40,reply_to_message:{message_id:327}}});
  }));
  async function receive(updateId:number){
    const value={update_id:updateId,message:{message_id:327,chat:{id:-200022,type:'supergroup'},from:{id:1855,is_bot:false},
      message_thread_id:40,text:command+' private synthetic text',entities:[{offset:0,length:command.length,type:'bot_command'}]}};
    const response=await runtime.app.request('/v1/runtime/channels/telegram/events',{
      method:'POST',body:JSON.stringify(value),headers:{'x-telegram-bot-api-secret-token':telegram.webhookSecret}});
    expect(response.status).toBe(200);
    const rows=(await (await runtime.app.request(base,{headers})).json()) as {items:{id:string;state:string}[]};
    return ledger.get(owner,rows.items.find(item=>item.state==='queued')!.id)!;
  }
  function finish(task:Awaited<ReturnType<typeof receive>>){
    const gate=task.approval!;
    ledger.decideApproval(owner,task.id,{approvalId:gate.id,actionDigest:gate.actionDigest,decision:'approve'});
    ledger.begin(owner,task.id);ledger.attach(owner,task.id,'synthetic-run');
    ledger.finish(owner,task.id,'synthetic-run',{state:'succeeded',summary:'private synthetic result'});
  }
  const send=(id:string,state='succeeded',provided=headers)=>runtime.app.request(base+'/'+id+'/send-status',{
    method:'POST',headers:provided,body:JSON.stringify({state})});
  try{
    const first=await receive(1234);
    expect((await send(first.id)).status).toBe(409);
    finish(first);
    expect((await send(first.id,'failed')).status).toBe(409);
    expect((await send(first.id,'succeeded',{authorization:'fixture rejected'})).status).toBe(401);
    expect(observed).not.toHaveBeenCalled();
    const deliveries=await Promise.all([send(first.id),send(first.id)]);
    expect(deliveries.map(r=>r.status).sort()).toEqual([200,409]);
    expect(observed).toHaveBeenCalledExactlyOnceWith({
      chat_id:-200022,message_thread_id:40,reply_parameters:{message_id:327,allow_sending_without_reply:false},
      text:'Rundo 任务 '+first.id+'：已完成。',
    });
    expect((await (await runtime.app.request(base+'/'+first.id,{headers})).json())).toMatchObject({statusDelivery:'sent'});
    const second=await receive(1235);finish(second);wrongThread=true;
    expect((await send(second.id)).status).toBe(502);
    expect((await send(second.id)).status).toBe(409);
    expect(observed).toHaveBeenCalledTimes(2);
  }finally{await runtime.close();db.close();}
},20_000);
