import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const {activatePreview,decodeTree,fetchTree,fetchTrace}=createRequire(import.meta.url)('../extensions/vscode/preview.cjs');
const root=randomUUID(),child=randomUUID(),other=randomUUID();
const rows=[
  {id:root,parentId:null,depth:0,state:'running',approvalState:null,text:'not for display'},
  {id:child,parentId:root,depth:1,state:'queued',approvalState:'pending'},
];

test('VS Code preview consumes authenticated loopback only and validates the scoped tree',async t=>{
  const token=randomBytes(32).toString('hex');
  const hits:string[]=[];
  const server=createServer((req,res)=>{
    hits.push(req.url??'');
    if(req.headers.authorization!=='Bearer '+token)return res.writeHead(401).end();
    if(req.url?.includes(other))return res.writeHead(307,{location:'/unexpected'}).end();
    if(req.url?.endsWith('/trace'))return res.end(JSON.stringify({events:[{seq:1,kind:'state',state:'queued',text:'private'}]}));
    res.end(JSON.stringify({nodes:rows}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(async()=>{await new Promise<void>(r=>server.close(()=>r()));});
  const port=(server.address() as {port:number}).port;
  const data=await fetchTree(root,token,port);
  assert.equal(data.children[0].id,child);
  assert.equal(data.text,undefined);
  assert.deepEqual(await fetchTrace(child,token,port),[{seq:1,kind:'state',state:'queued'}]);
  await assert.rejects(fetchTree(other,token,port));
  await assert.rejects(fetchTree('../../elsewhere',token,port));
  assert.deepEqual(hits,['/v1/tasks/'+root+'/tree','/v1/tasks/'+child+'/trace','/v1/tasks/'+other+'/tree']);
  assert.throws(()=>decodeTree({nodes:[rows[0],{...rows[1],parentId:other}]},root));
  assert.throws(()=>decodeTree({nodes:[...rows,rows[1]]},root));
});

test('VS Code host registers only read-only controls and forget clears stale reads',async()=>{
  const commands=new Map<string,(item?:{id:string})=>Promise<void>>();
  const output:string[]=[];
  const notices:string[]=[];
  const input:string[]=[];
  const secrets=new Map<string,string>();
  let provider:{getChildren:(node?:unknown)=>Array<{id:string}>;getTreeItem:(node:unknown)=>{description:string}}|undefined;
  const mockHost={
    EventEmitter:class { event=()=>{};fire(){} },
    TreeItem:class {},
    TreeItemCollapsibleState:{Expanded:2,None:0},
  };
  const host={...mockHost,window:{
    createTreeView:(_id:string,options:{treeDataProvider:typeof provider})=>{provider=options.treeDataProvider;return {dispose(){}};},
    createOutputChannel:()=>({appendLine:(s:string)=>output.push(s),clear:()=>{output.length=0;},show:()=>{}}),
    showInputBox:async()=>input.shift(),
    showInformationMessage:async(msg:string)=>{notices.push(msg);},
    showWarningMessage:async(msg:string)=>{notices.push(msg);},
  },commands:{registerCommand(name:string,call:()=>Promise<void>){commands.set(name,call);return {dispose(){}};}}};
  let resolveSlow:(value:unknown)=>void=()=>{};
  let markEntered:()=>void=()=>{};
  const entered=new Promise<void>(resolve=>{markEntered=resolve;});
  const context={subscriptions:[],secrets:{
    get:async(k:string)=>secrets.get(k),store:async(k:string,v:string)=>{secrets.set(k,v);},delete:async(k:string)=>{secrets.delete(k);},
  }};
  activatePreview(host,context,async (id:string)=>{
    if(id===other){markEntered();return new Promise(resolve=>{resolveSlow=resolve;});}
    return decodeTree({nodes:rows},id);
  },async(id:string)=>{
    assert.equal(id,child);
    return [{seq:1,kind:'state',state:'queued'}];
  });
  const manifest=JSON.parse(await readFile(new URL('../extensions/vscode/package.json',import.meta.url),'utf8'));
  assert.deepEqual([...commands.keys()].sort(),manifest.contributes.commands.map((x:{command:string})=>x.command).sort());
  input.push(randomBytes(32).toString('hex'));await commands.get('rundo.preview.configure')!();
  input.push(root);await commands.get('rundo.preview.open')!();
  assert.equal(provider!.getChildren()[0].id,root);
  assert.equal(provider!.getTreeItem(provider!.getChildren()[0]).description,'running');
  await commands.get('rundo.preview.trace')!({id:child});
  assert.deepEqual(output,['Local Mock task: '+child,'1  state  queued']);
  await commands.get('rundo.preview.trace')!({id:other});
  assert.deepEqual(notices,['Rundo: open the local task tree first.']);
  input.push(other);const slow=commands.get('rundo.preview.open')!();
  await entered;
  await commands.get('rundo.preview.forget')!();
  resolveSlow({id:other,children:[]});await slow;
  assert.deepEqual(provider!.getChildren(),[]);
  assert.equal(secrets.size,0);
  assert.deepEqual(output,[]);
  assert.equal(notices.length,1);
});
