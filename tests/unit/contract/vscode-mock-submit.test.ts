import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import test from 'node:test';

const {submitMockTask}=createRequire(import.meta.url)('../../helpers/vscode-preview/mock-submit.cjs');
test('explicit editor Mock submission sends only typed input to loopback and preserves identity on acknowledgement loss',async t=>{
  const token='a'.repeat(64),taskId=randomUUID(),requestId=randomUUID(),calls:unknown[]=[];
  const server=createServer(async(req,res)=>{
    assert.equal(req.method,'POST');
    assert.equal(req.url,'/v1/tasks');
    assert.equal(req.headers.authorization,'Bearer '+token);
    const buffers:Buffer[]=[];
    for await(const chunk of req)buffers.push(Buffer.from(chunk));
    calls.push(JSON.parse(Buffer.concat(buffers).toString('utf8')));
    if(calls.length===1){res.destroy();return;}
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
      task:{id:taskId,state:'queued',text:'do not return raw response'},duplicate:true,
    }));
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});
  const port=(server.address() as {port:number}).port;
  await assert.rejects(submitMockTask('explicit test text',requestId,token,port),/not confirmed/);
  assert.deepEqual(await submitMockTask('explicit test text',requestId,token,port),{id:taskId,state:'queued',duplicate:true});
  assert.deepEqual(calls,[0,1].map(()=>({
    channel:'vscode',installation:'preview',thread:'vscode-console',messageId:requestId,text:'explicit test text',
  })));
  await assert.rejects(submitMockTask('ignore','path not an id',token,port),/Invalid local Mock input/);
  assert.equal(calls.length,2);
});

test('editor command requires trust, retains the same draft on lost ack, and forget aborts in-flight submission',async()=>{
  const {activatePreview}=createRequire(import.meta.url)('../../helpers/vscode-preview/preview.cjs');
  const commands=new Map<string,()=>Promise<void>>(),credentials=new Map<string,string>();
  const token='a'.repeat(64),id=randomUUID();
  credentials.set('rundo.localPreview.token',token);
  const warnings:string[]=[],issued:string[]=[],loads:string[]=[];
  let formCount=0,workspace={isTrusted:false},held:AbortSignal|undefined;
  const entered=Promise.withResolvers<void>(),release=Promise.withResolvers<void>();
  const host={
    workspace,
    EventEmitter:class {event=()=>{};fire(){}},
    TreeItem:class {},
    TreeItemCollapsibleState:{Expanded:2,None:0},
    commands:{registerCommand(name:string,run:()=>Promise<void>){commands.set(name,run);return {dispose(){}};}},
    window:{
      createTreeView:()=>({dispose(){}}),
      showInputBox:async()=>{formCount++;return 'fixture typed text';},
      showInformationMessage:async()=>{},
      showWarningMessage:async(value:string)=>{warnings.push(value);},
    },
  };
  const context={subscriptions:[],secrets:{
    get:async(k:string)=>credentials.get(k),delete:async(k:string)=>{credentials.delete(k);},
  }};
  activatePreview(host,context,async(found:string)=>{
    loads.push(found);return {id:found,children:[]};
  },undefined,undefined,undefined,async(text:string,key:string,secret:string,port:number,signal:AbortSignal)=>{
    assert.equal(text,'fixture typed text');assert.equal(secret,token);assert.equal(port,8787);
    issued.push(key);
    if(issued.length===1)throw Error('missing acknowledgement');
    if(issued.length===3){held=signal;entered.resolve();await release.promise;}
    return {id,state:'queued',duplicate:issued.length===2};
  });
  const submit=commands.get('rundo.preview.submitMock')!;
  await submit();
  assert.equal(formCount,0);
  workspace.isTrusted=true;
  await submit();
  await submit();
  assert.equal(issued[0],issued[1]);
  assert.equal(warnings.length,1);
  assert.deepEqual(loads,[id]);
  const late=submit();await entered.promise;
  assert.notEqual(issued[2],issued[1]);
  await commands.get('rundo.preview.forget')!();
  assert.equal(held?.aborted,true);
  release.resolve();await late;
  assert.deepEqual(loads,[id]);
  assert.equal(credentials.size,0);
});
