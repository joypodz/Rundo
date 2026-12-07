import assert from 'node:assert/strict';
import {createHmac,randomBytes} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import test from 'node:test';
import {Ledger} from '../packages/db/src/index.ts';
import {MockDriver} from '../packages/agent-drivers/src/mock.ts';
import {ControlPlane} from '../apps/server/src/control-plane.ts';
import {makeApp} from '../apps/server/src/app.ts';

const who={tenant:'test',actor:'owner'};
const key=randomBytes(32).toString('hex');
const incoming={channel:'cli',installation:'fixture',thread:'local',messageId:'agent-status',text:'private fixture'} as const;

test('signed synthetic webhook reconciles one original execution, including lost replies and restart',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-agent-callback-')),file=join(dir,'task.sqlite');
  let db=new Ledger(file);
  t.after(async()=>{db.close();await rm(dir,{recursive:true,force:true});});
  const app=()=>makeApp(new ControlPlane(db,new MockDriver(),'preview-mock'),req=>{
    const actor=req.headers.get('authorization');return actor?{...who,actor}:undefined;
  },undefined,undefined,undefined,false,undefined,false,false,undefined,undefined,key);
  const {task}=db.receive(who,incoming,'preview-mock');
  assert.equal(db.begin(who,task.id),true);db.attach(who,task.id,'remote-fixture');
  const path='/v1/mock/tasks/'+task.id+'/agent-callback';
  const request=(value:object,actor='owner',signedBody?:object,stamp=Date.now())=>{
    const time=String(stamp),body=JSON.stringify(value);
    const signed=createHmac('sha256',Buffer.from(key,'hex')).update('rundo/mock-agent/v1\n'+task.id+'\n'+time+'\n')
      .update(signedBody?JSON.stringify(signedBody):body).digest('hex');
    return app().request(path,{method:'POST',body,headers:{
      authorization:actor,'content-type':'application/json','x-rundo-agent-time':time,'x-rundo-agent-signature':'v1='+signed,
    }});
  };
  const running={externalId:'remote-fixture',seq:1,state:'running'};
  assert.equal((await request(running,'')).status,401);
  assert.equal((await request(running,'other')).status,404);
  assert.equal((await request(running,'owner',{...running,seq:2})).status,401);
  assert.equal((await request(running,'owner',undefined,Date.now()-400_000)).status,401);
  assert.equal((await request({...running,externalId:'other'})).status,404);
  assert.equal((await request({...running,seq:2})).status,409);
  assert.deepEqual(await (await request(running)).json(),{seq:1,state:'running',duplicate:false});
  assert.equal(db.flagCancel(who,task.id)?.state,'cancel_requested');
  assert.deepEqual(await (await request(running)).json(),{seq:1,state:'cancel_requested',duplicate:true});
  const finished={...running,seq:2,state:'cancelled'};
  assert.deepEqual(await (await request(finished)).json(),{seq:2,state:'cancelled',duplicate:false});
  db.close();db=new Ledger(file);
  assert.deepEqual(await (await request(finished)).json(),{seq:2,state:'cancelled',duplicate:true});
  assert.equal((await request({...finished,state:'succeeded'})).status,409);
  assert.equal((await request({...finished,seq:3})).status,409);
  assert.equal(db.receipts(who).length,1);
  assert.equal(db.get(who,task.id)?.state,'cancelled');
});
