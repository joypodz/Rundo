import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {chooseImAssociation,imAssociationLabel} from '../../packages/core/src/routing/im-association.ts';
import {createImAssociation} from '../../apps/server/src/gateway/im-association.ts';
import type {Task} from '../../packages/db/src/runtime/types.ts';
import type {RuntimeChannelRegistration} from '../../apps/server/src/gateway/channel-intake.ts';

const marked=(tags:string,work='ISSUE-23',intent='fix')=>`[rundo-review ${work} ${intent} ${tags}]\nPrivate text with no role in matching`;
const label=(tags:string,work?:string,intent?:string)=>imAssociationLabel(marked(tags,work,intent))!;
const owner={tenant:'tenant',actor:'owner'};
const reg:RuntimeChannelRegistration={
  slack:{team:'TEAM',app:'APP',channel:'ROOM',bot:'BOT',user:'USER',signingSecret:'synthetic123456789',associationWorkspace:'work'},
  feishu:{installation:'site',app:'app',tenant:'tenant',chat:'oc_room',user:'ou_owner',bot:'ou_bot',encryptKey:'test-encryption-only',
    verificationToken:'test-verification-only',associationWorkspace:'work'},
};
function sample(channel:'slack'|'feishu',text:string):Task{
  const id=randomUUID();
  return {id,...owner,channel,installation:channel==='slack'?'slack-live-TEAM-APP':'feishu-live-site',
    thread:channel==='slack'?'ROOM:123':'oc_room:om_root',driverId:'local-acp',text,state:'queued',externalId:null,
    cancelPending:0,summary:null,approval:{id:randomUUID(),action:'start',actionDigest:'a'.repeat(64),expiresAt:9_000_000,state:'pending'}};
}
it('requires an explicit bounded work reference, matching declared intent, >.85 overlap and a >=.15 lead',()=>{
  const tags='cookie login 过期 回调 parser cache retry',src=label(tags);
  const one={id:1,label:label(tags)},close={id:2,label:label('cookie login 过期 回调 parser cache')};
  expect(chooseImAssociation(src,[one])).toBe(one);
  expect(chooseImAssociation(src,[close])).toBe(close);
  expect(chooseImAssociation(src,[one,close])).toBeUndefined();
  expect(chooseImAssociation(src,[one,one])).toBeUndefined();
  expect(chooseImAssociation(src,[{label:label(tags,'ISSUE-24')},{label:label(tags,'ISSUE-23','test')},
    {label:label('cookie login 过期 回调 parser')}])).toBeUndefined();
  for(const text of ['今天中午吃什么',marked('cookie cookie login'),marked('cookie login'),marked('cookie login refresh','maybe'),
    '[rundo-review ISSUE-23 fix cookie login refresh]',marked('cookie login <script>')])
    expect(imAssociationLabel(text)).toBeUndefined();
});
it('never guesses a workspace, enrolls a replay, crosses principals or silently evicts competing matches',async()=>{
  let now=1000;const make=(workspace='work',registration=reg)=>createImAssociation(registration,workspace,owner,'local-acp',()=>now);
  expect(make('default')).toBeUndefined();expect(make('other')).toBeUndefined();
  expect(make('work',{...reg,slack:{...reg.slack!,associationWorkspace:undefined}})).toBeUndefined();
  const index=make()!,data=new Map<string,Task>(),get=async(_who:typeof owner,id:string)=>data.get(id);
  function observe(t:Task,duplicate=false,who=owner){
    data.set(t.id,t);
    index.observe(who,{channel:t.channel,installation:t.installation,thread:t.thread,messageId:t.id,text:t.text},{task:t,duplicate});
  }
  const text=marked('alpha beta gamma'),one=sample('slack',text),two=sample('feishu',text);
  observe(one);observe(two,true);observe({...two,thread:'oc_else:om_root'});observe(two,false,{...owner,actor:'other'});
  expect(await index.preview(owner,one.id,get)).toBe(null);
  observe(two);expect(await index.preview(owner,one.id,get)).toEqual({taskId:two.id,channel:'feishu'});
  expect(await index.preview({...owner,tenant:'other'},one.id,get)).toBe(null);
  data.set(two.id,{...two,state:'succeeded'});expect(await index.preview(owner,one.id,get)).toBe(null);
  data.set(two.id,two);
  for(let i=0;i<63;i++)observe(sample('slack',text)); // entire window is quarantined, not truncated
  expect(await index.preview(owner,one.id,get)).toBe(null);
  now+=599_999;observe(one);observe(two);expect(await index.preview(owner,one.id,get)).toBe(null);
  now++;observe(one);observe(two);expect(await index.preview(owner,one.id,get)).toEqual({taskId:two.id,channel:'feishu'});
  now+=600_000;expect(await index.preview(owner,one.id,get)).toBe(null);
});
