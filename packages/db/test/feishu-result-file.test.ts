import assert from 'node:assert/strict';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {postgresRuntimeMigration,PostgresRuntimeRepository} from '../src/runtime/postgres.ts';
import {postgresIntakeReceipts} from '../src/runtime/intake-receipts.ts';

test('PostgreSQL only serves oversized visible output from the confirmed terminal card, owner and exact attached run',async t=>{
  const pg=new PGlite();t.after(()=>pg.close());await pg.exec(postgresRuntimeMigration);
  const who={tenant:'tenant',actor:'owner'},registration='feishu-live-fixture',binding='3'.repeat(64);
  const ledger=new PostgresRuntimeRepository(pg,()=>2000),store=postgresIntakeReceipts(pg);
  for(const n of [4000,4001]){
    const {task}=await ledger.receive(who,{channel:'feishu',installation:registration,thread:'oc_group:om_root_'+n,
      messageId:'event-'+n,text:'private prompt'},'local-acp',90_000,{workspace:'default',mode:'direct',intakeNotice:'accepted'});
    const notice=(await store.take(who,{feishu:registration},2000))!;
    await store.settle(who,task.id,'sent');await store.liveCards.bind(who,notice,'om_child_'+n,binding,2000);
    await pg.query("UPDATE rundo_runtime_tasks SET state='succeeded',external_id='visible' WHERE id=$1",[task.id]);
    const result='🧪'.repeat(n-1)+'文';
    await pg.query("INSERT INTO rundo_runtime_output VALUES($1,1,'not-attached','other','sensitive-other-run',19),($1,2,'visible','answer',$2,$3)",
      [task.id,result,Buffer.byteLength(result)]);
    const claim=(await store.liveCards.take(who,registration,binding,2400))!;
    assert.equal(Boolean(claim.longResult),n>4000);
    assert.equal(await store.liveCards.result(who,task.id,registration,binding),undefined);
    await store.liveCards.settle(who,claim,true,2400);
    assert.equal(await store.liveCards.result({...who,actor:'another'},task.id,registration,binding),undefined);
    assert.equal(await store.liveCards.result(who,task.id,registration,'b'.repeat(64)),undefined);
    assert.equal(await store.liveCards.result(who,task.id,registration,binding),n>4000?result:undefined);
  }
});
