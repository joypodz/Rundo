import assert from 'node:assert/strict';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';
import {PostgresRuntimeRepository,postgresRuntimeMigration} from '../src/runtime/postgres.ts';
import {postgresIntakeReceipts} from '../src/runtime/intake-receipts.ts';
import {pgFeishuFollowupReviews} from '../src/runtime/feishu-followup-reviews.ts';

test('PostgreSQL will not bind an unconfirmed, rebound or ambiguous native Feishu reply',async t=>{
  const pg=new PGlite();t.after(()=>pg.close());await pg.exec(postgresRuntimeMigration);
  const who={actor:'owner',tenant:'tenant'},driverId='local-acp',chat='oc_chat',installation='feishu-live-installed',
    registration='a'.repeat(64),nativeCardBinding='b'.repeat(64),thread=chat+':om_root',parentCard='om_child';
  const scope={registration,driverId,chat,installation,nativeCardBinding},store=pgFeishuFollowupReviews(pg,scope);
  const ledger=new PostgresRuntimeRepository(pg),notices=postgresIntakeReceipts(pg);
  const first={channel:'feishu',installation,thread,messageId:'first',text:'primary task'} as const;
  const session={workspace:'work',mode:'direct',feishuRegistration:registration,intakeNotice:'accepted'} as const;
  const {task}=await ledger.receive(who,first,driverId,900_000,session);
  const notice=(await notices.take(who,{feishu:installation},Date.now()))!;
  await notices.liveCards.bind(who,notice,parentCard,nativeCardBinding,Date.now());
  const write=(eid:string,text:string)=>store.offer(who,{parentCard},thread,eid,'om_'+eid,text);
  await write('first_rejected','unconfirmed');assert.deepEqual(await store.pending(who),[]);
  await notices.settle(who,task.id,'sent');
  await notices.liveCards.bind(who,notice,parentCard,nativeCardBinding,Date.now());
  const rebound=pgFeishuFollowupReviews(pg,{...scope,nativeCardBinding:'c'.repeat(64)});
  await rebound.offer(who,{parentCard},thread,'rebound','om_rebound','wrong binding');
  await store.offer({...who,actor:'another'},{parentCard},thread,'wrong_owner','om_wrong','another owner');
  await store.offer(who,{parentCard},chat+':om_unrelated','wrong_root','om_unrelated_msg','wrong root');
  assert.deepEqual(await store.pending(who),[]);
  await write('approved_route','scoped reply');await write('approved_route','replay');
  const reviews=await store.pending(who);assert.equal(reviews.length,1);
  assert.equal(reviews[0]!.taskId,task.id);assert.equal(reviews[0]!.text,'scoped reply');
  // Even an older task with a different driver and no review binding disqualifies thread inference.
  await ledger.receive(who,{...first,messageId:'old_other'},'other-driver');
  await write('ambiguous','does not resolve');assert.deepEqual(await store.pending(who),reviews);
});
