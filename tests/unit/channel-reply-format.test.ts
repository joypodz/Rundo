import assert from 'node:assert/strict';
import {test} from 'vitest';
import {formatStatusReply} from '../../packages/channels/src/delivery/reply-format.ts';

const base={id:'task-a:terminal',taskId:'task-a',tenant:'one',installation:'one-install',taskState:'succeeded'} as const;
test('status reply descriptors keep the subscribed thread and never include input content',()=>{
  const withExtra={...base,channel:'slack' as const,thread:'C123:1767225591.000001',summary:'private task output'};
  const slack=formatStatusReply(withExtra);
  assert.deepEqual(slack,{provider:'slack',path:'/api/chat.postMessage',
    body:{channel:'C123',thread_ts:'1767225591.000001',text:'Rundo 任务 task-a：已完成。',mrkdwn:false,unfurl_links:false,unfurl_media:false},
    deduplicationWindowMs:0});
  assert.doesNotMatch(JSON.stringify(slack),/private task output/);
  assert.throws(()=>formatStatusReply({...withExtra,thread:'C123'}),/原线程无效/);
  assert.throws(()=>formatStatusReply({...withExtra,taskId:'<!channel>'}),/回执标识无效/);
});
test('Feishu request identifiers are stable only within the same scoped reply intent',()=>{
  const input={...base,channel:'feishu' as const,thread:'oc_fixture:om_root'};
  const reference=formatStatusReply(input);
  assert.equal(reference.provider,'feishu');
  if(reference.provider!=='feishu')throw Error('wrong provider');
  assert.equal(reference.path,'/open-apis/im/v1/messages/om_root/reply');
  assert.match(reference.body.uuid,/^[a-f0-9-]{36}$/);
  assert.equal(reference.body.reply_in_thread,true);
  assert.equal(reference.deduplicationWindowMs,3_600_000);
  assert.deepEqual(formatStatusReply(input),reference);
  assert.notDeepEqual(formatStatusReply({...input,installation:'another'}),reference);
  assert.notDeepEqual(formatStatusReply({...input,taskState:'failed'}),reference);
  assert.throws(()=>formatStatusReply({...input,thread:'oc_fixture:../../target'}),/原线程无效/);
});
