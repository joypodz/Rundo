import type {ThreadReceiptProps} from '../apps/web/src/web-thread-receipt-view.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import {webThreadPreviewScript} from '../apps/web/src/web-thread-preview.ts';

for(const react of [false,true])
test('Web thread preview drops stale or private metadata with '+(react?'React view':'source fallback'),async()=>{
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
  let shown:ThreadReceiptProps|undefined;
  let hold:{started:()=>void;release:Promise<void>}|undefined;
  let resultMode:'inline'|'attachment'|'forged'='inline';
  const active=new AbortController(),downloads:string[]=[];
  const resultPath='/v1/mock/channels/slack/tasks/'+taskId+'/result',query='?thread='+encodeURIComponent(id);
  const bound=vm.runInNewContext(webThreadPreviewScript+'\n({resetThreadPreview,threadPreviewControls,threadPreviewPanelChange})',{
    by,inboxView:react,rundoInboxView:{mountThreadReceipts(){return {render(view:ThreadReceiptProps){shown=view;}};}},
    controls:()=>{},act:(work:(run:unknown)=>unknown)=>work(active),operation:active,token:'private-fixture',
    Blob,setTimeout:(run:()=>void)=>run(),
    URL:{createObjectURL(blob:Blob){assert.equal(blob.size,4001);return 'blob:fixture';},revokeObjectURL(){}},
    document:{createElement(){return {href:'',download:'',click(){downloads.push(this.href+' '+this.download);}};}},
    fetch:async(path:string,options:RequestInit)=>{
      assert.equal(path,resultPath+'/attachment'+query);
      assert.deepEqual(new Headers(options.headers).get('authorization'),'Bearer private-fixture');
      assert.equal(options.redirect,'error');
      return new Response('x'.repeat(4001),{headers:{'content-type':'text/plain; charset=utf-8','content-disposition':'attachment; filename="result.log"'}});
    },
    uuid:/^[a-f0-9-]{36}$/,terminal:new Set(['succeeded','failed','cancelled']),
    request:async(_run:unknown,path:string)=>{
      requests.push(path);
      if(path.endsWith('/capabilities'))return {mode:'mock-only',realProviders:false,local:{channelFixture:true}};
      if(move)by('thread-preview-id').value=other;
      if(path===resultPath+query)return {v:1,mockOnly:true,taskId,state:'succeeded',result:resultMode==='inline'?
        {kind:'inline',text:'<b>test</b>'}:{kind:'attachment',bytes:4001,name:'result.log',
          path:resultMode==='forged'?'https://malicious.invalid':resultPath+'/attachment'+query}};
      if(hold){const active=hold;hold=undefined;active.started();await active.release;}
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
  if(react)assert.deepEqual(JSON.parse(JSON.stringify(shown?.groups)),[
    {label:'待审批',rows:[]},{label:'本机待领取',rows:[]},{label:'需人工核对',rows:[taskId+' · 已成功 · 尝试 1 次']},
  ]);
  else assert.deepEqual(JSON.parse(output.textContent),{待审批:[],本机待领取:[],需人工核对:[{taskId,state:'succeeded',attempts:1}]});
  const cleared=()=>react?shown?.groups.length===0:output.textContent==='';
  const visible=()=>react?shown?.groups.length===3:output.textContent!=='';
  const started=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  hold={started:started.resolve,release:release.promise};
  const old=submit({preventDefault(){}});await started.promise;
  bound.threadPreviewPanelChange('safety');bound.threadPreviewPanelChange('nodes');
  release.resolve();await old;
  assert.equal(cleared(),true);
  await submit({preventDefault(){}});
  assert.equal(visible(),true);
  const changed=Promise.withResolvers<void>(),resume=Promise.withResolvers<void>();
  hold={started:changed.resolve,release:resume.promise};
  const oldQuery=submit({preventDefault(){}});await changed.promise;
  input.value=other;input.events.get('input')!({preventDefault(){}});
  input.value=id;input.events.get('input')!({preventDefault(){}});
  resume.resolve();await oldQuery;
  assert.equal(cleared(),true);

  move=true;
  await submit({preventDefault(){}});
  assert.equal(input.value,other);
  assert.equal(cleared(),true);
  move=false;input.value=id;by('thread-result-task').value=taskId;
  bound.threadPreviewControls(true);
  assert.equal(by('thread-result-open').disabled,false);
  const resultSubmit=by('thread-result-form').events.get('submit')!;
  await resultSubmit({preventDefault(){}});
  assert.equal(by('thread-result-output').textContent,'<b>test</b>');
  resultMode='attachment';
  await resultSubmit({preventDefault(){}});
  bound.threadPreviewControls(true);
  assert.equal(by('thread-result-download').disabled,false);
  assert.match(by('thread-result-output').textContent,/result.log.*4001/);
  await by('thread-result-download').events.get('click')!({preventDefault(){}});
  assert.deepEqual(downloads,['blob:fixture result.log']);
  resultMode='forged';
  await assert.rejects(resultSubmit({preventDefault(){}}) as Promise<unknown>,/thread attachment/);
  bound.threadPreviewControls(true);
  assert.equal(by('thread-result-download').disabled,true);
});
