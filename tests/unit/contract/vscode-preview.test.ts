import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {chmod,mkdir,mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

const {activatePreview,decodeTree,fetchTree,fetchTrace}=createRequire(import.meta.url)('../../helpers/vscode-preview/preview.cjs');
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

test('VS Code host registers its declared controls and forget clears stale reads',async()=>{
  const commands=new Map<string,(item?:{id:string})=>Promise<void>>();
  const output:string[]=[];
  const notices:string[]=[];
  const input:string[]=[];
  const secrets=new Map<string,string>();
  type File={scheme:string;fsPath:string};
  let chosen:File[]=[];
  let pendingSelection:Promise<File[]>|undefined;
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
    showOpenDialog:async()=>pendingSelection??chosen,
    showInformationMessage:async(msg:string)=>{notices.push(msg);},
    showWarningMessage:async(msg:string)=>{notices.push(msg);},
  },commands:{registerCommand(name:string,call:()=>Promise<void>){commands.set(name,call);return {dispose(){}};}}};
  let resolveSlow:(value:unknown)=>void=()=>{};
  let markEntered:()=>void=()=>{};
  const entered=new Promise<void>(resolve=>{markEntered=resolve;});
  const context={subscriptions:[],secrets:{
    get:async(k:string)=>secrets.get(k),store:async(k:string,v:string)=>{secrets.set(k,v);},delete:async(k:string)=>{secrets.delete(k);},
  }};
  const fileToken=randomBytes(32).toString('hex');
  let followSignal:AbortSignal|undefined;
  let followRow:((row:unknown)=>void)|undefined;
  let releaseFollow!:()=>void;
  const waitFollow=new Promise<void>(resolve=>{releaseFollow=resolve;});
  let followEntered!:()=>void;
  const enteredFollow=new Promise<void>(resolve=>{followEntered=resolve;});
  activatePreview(host,context,async (id:string)=>{
    if(id===other){markEntered();return new Promise(resolve=>{resolveSlow=resolve;});}
    return decodeTree({nodes:rows},id);
  },async(id:string)=>{
    assert.equal(id,child);
    return [{seq:1,kind:'state',state:'queued'}];
  },async(path:string)=>{
    assert.equal(path,'/synthetic/local.token');return fileToken;
  },async (id:string,token:string,options:{signal:AbortSignal;onRow:(row:unknown)=>void})=>{
    assert.equal(id,child);assert.equal(token,fileToken);
    followSignal=options.signal;followRow=options.onRow;
    followRow({seq:1,kind:'state',state:'running'});followEntered();
    await waitFollow;
    return {result:'terminal'};
  });
  const manifest=JSON.parse(await readFile(new URL('../../helpers/vscode-preview/package.json',import.meta.url),'utf8'));
  assert.deepEqual([...commands.keys()].sort(),manifest.contributes.commands.map((x:{command:string})=>x.command).sort());
  input.push(randomBytes(32).toString('hex'));await commands.get('rundo.preview.configure')!();
  chosen=[{scheme:'file',fsPath:'/synthetic/local.token'}];
  await commands.get('rundo.preview.importToken')!();
  assert.equal([...secrets.values()][0],fileToken);
  input.push(root);await commands.get('rundo.preview.open')!();
  assert.equal(provider!.getChildren()[0].id,root);
  assert.equal(provider!.getTreeItem(provider!.getChildren()[0]).description,'running');
  await commands.get('rundo.preview.trace')!({id:child});
  assert.deepEqual(output,['Local Mock task: '+child,'1  state  queued']);
  await commands.get('rundo.preview.trace')!({id:other});
  assert.deepEqual(notices,['Rundo: open the local task tree first.']);
  const following=commands.get('rundo.preview.follow')!({id:child});
  await enteredFollow;
  assert.deepEqual(output,['Local Mock task: '+child,'1  state  running']);
  input.push(other);const slow=commands.get('rundo.preview.open')!();
  await entered;
  let finishPicker!:(file:File[])=>void;
  pendingSelection=new Promise<File[]>(resolve=>{finishPicker=resolve;});
  const lateImport=commands.get('rundo.preview.importToken')!();
  await commands.get('rundo.preview.forget')!();
  assert.equal(followSignal?.aborted,true);
  followRow?.({seq:2,kind:'state',state:'succeeded'});
  releaseFollow();await following;
  finishPicker(chosen);await lateImport;
  resolveSlow({id:other,children:[]});await slow;
  assert.deepEqual(provider!.getChildren(),[]);
  assert.equal(secrets.size,0);
  assert.deepEqual(output,[]);
  assert.equal(notices.length,1);
});


test('VS Code can import only an explicitly chosen private regular token on supported Unix',{skip:typeof process.getuid!=='function'},async t=>{
  const {readLocalToken}=createRequire(import.meta.url)('../../helpers/vscode-preview/local-token.cjs');
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-vscode-token-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const folder=join(root,'private');await mkdir(folder,{mode:0o700});
  const token='a'.repeat(64),file=join(folder,'local.token');
  await writeFile(file,token+'\n',{mode:0o600});
  assert.equal(await readLocalToken(file),token);
  await chmod(file,0o644);
  await assert.rejects(readLocalToken(file),/Unsafe/);
  await chmod(file,0o600);
  await chmod(folder,0o755);
  await assert.rejects(readLocalToken(file),/Unsafe/);
  await chmod(folder,0o700);
  const alias=join(root,'alias');await symlink(folder,alias,'dir');
  await assert.rejects(readLocalToken(join(alias,'local.token')),/Unsafe/);
  await rm(file);await symlink(join(root,'elsewhere'),file);
  await assert.rejects(readLocalToken(file));
});

test('VS Code cancellation only acts on the displayed task after confirmation',async()=>{
  const commands=new Map<string,(item?:{id:string})=>Promise<void>>();
  const notices:string[]=[];
  let reads=0,writes=0,choice:unknown;
  const host={
    EventEmitter:class {event=()=>{};fire(){}},
    workspace:{isTrusted:true},
    window:{
      createTreeView:()=>({dispose(){}}),
      showInputBox:async()=>root,
      showInformationMessage:async(s:string)=>{notices.push(s);},
      showWarningMessage:async()=>choice,
    },
    commands:{registerCommand(name:string,call:(item?:{id:string})=>Promise<void>){
      commands.set(name,call);return {dispose(){}};
    }},
  };
  const preview={subscriptions:[],secrets:{get:async()=> 'f'.repeat(64),delete:async()=>{}}};
  const read=async (id:string)=>{reads++;assert.equal(id,child);return {id,state:'queued',requested:false};};
  const write=async (id:string)=>{writes++;assert.equal(id,child);return {id,state:'cancel_requested',requested:true};};
  activatePreview(host,preview,async()=>decodeTree({nodes:rows},root),undefined,undefined,undefined,undefined,read,write);
  await commands.get('rundo.preview.open')!();
  const request=commands.get('rundo.preview.cancelMock')!;
  await request({id:other});
  assert.equal(reads,0);
  await request({id:child});
  assert.equal(reads,1);assert.equal(writes,0);
  const confirm=Promise.withResolvers<unknown>(),entered=Promise.withResolvers<void>();
  host.window.showWarningMessage=()=>{entered.resolve();return confirm.promise;};
  const stale=request({id:child});
  await entered.promise;
  await commands.get('rundo.preview.forget')!();
  confirm.resolve('Request Mock cancellation');
  await stale;
  assert.equal(writes,0);
  host.window.showWarningMessage=async()=>choice;
  choice='Request Mock cancellation';
  await commands.get('rundo.preview.open')!();
  await request({id:child});
  assert.equal(writes,1);
  assert.match(notices.at(-1)!,/has not confirmed stopping/);
});
