import assert from 'node:assert/strict';
import test from 'node:test';
import {FeishuReplyAdapter} from '../../../packages/channels/src/delivery/feishu.ts';
import {ExternalDispatcher} from '../../../packages/channels/src/index.ts';
import {Ledger} from '../../helpers/server/data/index.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';

const scope={tenant:'tenant',channel:'feishu',installation:'fixture'} as const;
const who={tenant:'tenant',actor:'owner'};
test('Feishu adapter retries an ambiguous fixture reply with the same UUID and validates its thread',async t=>{
  const ledger=new Ledger(':memory:'),driver=new MockDriver(),api=new ControlPlane(ledger,driver,'mock');
  t.after(()=>ledger.close());
  const message={channel:'feishu',installation:'fixture',thread:'oc_group:om_root',messageId:'event',text:'private prompt'};
  const {task}=api.receiveExternal(scope,who,message,()=>true)!;
  await api.tick(who,task.id);
  driver.finish(api.get(who,task.id)!.externalId!);
  await api.tick(who,task.id);
  const wire:unknown[]=[],seen=new Set<string>();
  const provider=new FeishuReplyAdapter(scope,async(path,body)=>{
    assert.equal(path,'/open-apis/im/v1/messages/om_root/reply');
    assert.doesNotMatch(body.content,/private prompt/);
    wire.push(body);seen.add(body.uuid);
    if(wire.length===1)throw Error('fixture lost acknowledgement');
    return {code:0,data:{message_id:'om_reply',root_id:'om_root',parent_id:'om_root'}};
  });
  const dispatcher=new ExternalDispatcher(ledger,scope,()=>true,provider),t0=Date.now();
  assert.equal(await dispatcher.deliverOne(t0),'retry');
  assert.equal(await dispatcher.deliverOne(t0+6000),'sent');
  assert.equal(seen.size,1);assert.deepEqual(wire[0],wire[1]);
  assert.equal(ledger.deliveryStatus(who,task.id)?.receipt,'om_reply');
});

test('Feishu adapter refuses other installations, arbitrary text and claimed receipts in a different thread',async()=>{
  let sends=0;
  const provider=new FeishuReplyAdapter(scope,async()=>{sends++;return {code:0,data:{message_id:'om_reply',root_id:'om_other'}};});
  const destination={channel:'feishu',installation:'fixture',thread:'oc_group:om_root'} as const;
  const reply={id:'abc:terminal',text:'Rundo 任务 abc：已完成。',destination};
  const signal=new AbortController().signal;
  await assert.rejects(provider.sendOnce({...reply,destination:{...destination,installation:'other'}},signal));
  await assert.rejects(provider.sendOnce({...reply,text:'arbitrary message'},signal));
  assert.equal(sends,0);
  await assert.rejects(provider.sendOnce(reply,signal),/未确认原线程/);
  assert.equal(sends,1);
});
