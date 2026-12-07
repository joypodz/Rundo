import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import {webThreadPreviewScript} from '../apps/server/src/web-thread-preview.ts';

test('Web thread preview displays scoped metadata and drops stale or private values',async()=>{
  type Handler=(event:{preventDefault():void})=>unknown;
  const ids=new Map<string,{value:string;textContent:string;disabled:boolean;events:Map<string,Handler>;addEventListener:(k:string,f:Handler)=>void}>();
  const by=(id:string)=>{
    if(!ids.has(id)){
      const events=new Map<string,Handler>();
      ids.set(id,{value:'',textContent:'',disabled:false,events,addEventListener:(k,f)=>{events.set(k,f);}});
    }
    return ids.get(id)!;
  };
  const taskId=randomUUID(),id='CFIXTURE:1000000000.000001',other='CFIXTURE:1000000000.000002';
  const requests:string[]=[];
  let move=false;
  const bound=vm.runInNewContext(webThreadPreviewScript+'\n({resetThreadPreview,threadPreviewControls})',{
    by,controls:()=>{},act:(work:(run:unknown)=>unknown)=>work({}),
    uuid:/^[a-f0-9-]{36}$/,terminal:new Set(['succeeded','failed','cancelled']),
    request:async(_run:unknown,path:string)=>{
      requests.push(path);
      if(path.endsWith('/capabilities'))return {mode:'mock-only',realProviders:false,local:{channelFixture:true}};
      if(move)by('thread-preview-id').value=other;
      return {v:1,mockOnly:true,provider:'slack',thread:id,pending:[],ready:[],
        review:[{taskId,taskState:'succeeded',attempts:1,secret:'must not display'}]};
    },
  });
  bound.resetThreadPreview();
  const input=by('thread-preview-id'),output=by('thread-preview-output');
  input.value='https://wrong.test';
  bound.threadPreviewControls(true);
  assert.equal(by('thread-preview-submit').disabled,true);
  input.value=id;
  bound.threadPreviewControls(true);
  assert.equal(by('thread-preview-submit').disabled,false);
  const submit=by('thread-preview-form').events.get('submit')!;
  await submit({preventDefault(){}});
  assert.deepEqual(requests,['/v1/mock/capabilities','/v1/mock/channels/slack/preview?thread=CFIXTURE%3A1000000000.000001']);
  assert.deepEqual(JSON.parse(output.textContent),{待审批:[],本机待领取:[],需人工核对:[{taskId,state:'succeeded',attempts:1}]});
  move=true;
  await submit({preventDefault(){}});
  assert.equal(input.value,other);
  assert.equal(output.textContent,'');
});
