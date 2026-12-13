import {expect,it} from 'vitest';
import {runInNewContext} from 'node:vm';
import {readComposerPreferencesJs} from '../../apps/web/src/chat/browser-sources.ts';
import {readComposerPreferences} from '../../apps/web/src/chat/composer-preferences.ts';
import {acpWebContract} from '../../packages/protocol/src/agent/acp-web.ts';
import {codexPermissions,supportsCodexPermissions} from '../../packages/core/src/session/composer-permissions.ts';

const id='ab'.repeat(32),model={configId:'provider',value:'a/b'},effort={configId:'reasoning',value:'high'};
const normal={v:1,main:{agent:{id:'second',revision:id},model,effort},mode:'auto',worker:{}};
const browser=runInNewContext('('+readComposerPreferencesJs+')') as typeof readComposerPreferences;
for(const parse of [readComposerPreferences,browser]){
  it('restores only stable profile IDs and ordinary preferences, including an independent default worker',()=>{
    const c=acpWebContract();
    expect(parse(normal,c)).toEqual(normal);
    const speedy={...normal,worker:{model,fast:true}};
    expect(parse(speedy,c)).toEqual(speedy);
    expect(parse({...normal,chat:'local:4b'},c)).toEqual({...normal,chat:'local:4b'});
    for(const change of [{v:2},{chat:'cloud:latest'},{chat:'http://other:4b'},{chat:['local:4b']},{mode:'full'},{mode:['auto']},{worker:null},{worker:{effort}},{main:{fast:true}},{main:{model,fast:1}},
      {worker:{model,effort:{...effort,value:'persistent'}}},{main:{agent:{id:'other'}}},
      {main:{model:{...model,name:'stale'}}},{worker:{model:{...model,value:'not an id'}}},{worker:{model,effort:model}},
      {directTarget:'x'},{once:normal.main},{main:{model,catalogId:id}},{main:{model,text:'draft'}},{mode:'ask',token:id}]){
      expect(parse({...normal,...change},c)).toBeUndefined();
    }
  });
}
it('recognizes only unambiguous standard permission IDs on the pinned bridge',()=>{
  const info={name:'@agentclientprotocol/codex-acp',version:'2.13.0'};
  expect(supportsCodexPermissions(true,info)).toBe(true);
  expect(supportsCodexPermissions(false,info)).toBe(false);
  expect(supportsCodexPermissions(true,{...info,version:'unknown'})).toBe(false);
  const mode={configId:'mode',category:'mode',type:'select',currentValue:'workspace-write',
    options:[{value:'workspace-write'},{value:'agent'},{value:'not-supported'}]};
  expect(codexPermissions([mode])).toEqual({allowed:['ask','auto'],current:'ask'});
  expect(codexPermissions([mode,mode])).toBeUndefined();
  expect(codexPermissions([{...mode,options:[...mode.options,{value:'agent'}]}])).toBeUndefined();
  const groups=[{groupId:'sandbox-modes',options:mode.options},{groupId:'profiles',options:[{value:'agent-full-access'}]}];
  expect(codexPermissions([{...mode,options:groups}])?.allowed).toEqual(['ask','auto']);
});
