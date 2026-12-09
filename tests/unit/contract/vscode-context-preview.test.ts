import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm,symlink,writeFile,link as hardLink} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

const {selectionSnapshot,contextHtml,selectionPrompt}=createRequire(import.meta.url)('../../helpers/vscode-preview/context-preview.cjs');

test('explicit VS Code preview bounds and escapes the selected local context without collecting diagnostic text',async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-ide-context-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path=join(root,'selection.ts'),privatePath=join(root,'.env'),link=join(root,'link.ts');
  await writeFile(path,'on-disk fixture not rendered');
  await writeFile(privatePath,'synthetic private fixture');
  await symlink(path,link);
  const pos=(line:number,character=0)=>({line,character});
  const selected='<script>synthetic text</script>';
  let reads=0;
  const document={uri:{scheme:'file',fsPath:path},version:1,
    offsetAt:(p:{line:number;character:number})=>p.character,
    getText:()=>{reads++;return selected;}};
  const selection={start:pos(2),end:pos(2,selected.length),isEmpty:false};
  const editor={document,selection};
  const host={window:{activeTextEditor:editor},workspace:{isTrusted:true,getWorkspaceFolder:()=>({uri:{scheme:'file',fsPath:root}})},
    languages:{getDiagnostics:()=>[
      {severity:1,range:{start:pos(2),end:pos(2,1)},message:'private diagnostic text'},
      {severity:0,range:{start:pos(3),end:pos(3,1)},message:'outside selection'},
    ]}};
  host.workspace.isTrusted=false;
  await assert.rejects(selectionSnapshot(host),/unavailable/);
  host.workspace.isTrusted=true;
  document.uri.fsPath=privatePath;await assert.rejects(selectionSnapshot(host),/unavailable/);
  document.uri.fsPath=link;await assert.rejects(selectionSnapshot(host),/unavailable/);
  document.uri.fsPath=path;selection.end.character=5000;
  await assert.rejects(selectionSnapshot(host),/unavailable/);
  assert.equal(reads,0);
  selection.end.character=selected.length;
  const stale=selectionSnapshot(host);
  document.version++;
  await assert.rejects(stale,/unavailable/);
  assert.equal(reads,0);
  const snapshot=await selectionSnapshot(host);
  assert.deepEqual(snapshot,{file:'selection.ts',text:selected,diagnostics:[{severity:'Warning',line:3}]});
  assert.equal(reads,1);
  const composed=selectionPrompt('Explain this', {...snapshot,diagnostics:[{severity:'Warning',line:3,message:'secret error body'}]});
  assert.match(composed,/Explain this[\s\S]*synthetic text/);
  assert.doesNotMatch(composed,/secret error body|on-disk fixture/);
  assert.throws(()=>selectionPrompt('Explain this',{...snapshot,file:'/private/path'}),/unavailable/);
  await hardLink(path,join(root,'hardlink-copy.ts'));
  await assert.rejects(selectionSnapshot(host),/unavailable/);
  assert.equal(reads,1);
  const html=contextHtml(snapshot);
  assert.match(html,/default-src 'none'/);
  assert.match(html,/&lt;script&gt;synthetic text/);
  assert.doesNotMatch(html,/<script>|private diagnostic text|on-disk fixture|outside selection/);
});

test('sending an editor selection requires explicit consent and unchanged editor content',async t=>{
  const {activatePreview}=createRequire(import.meta.url)('../../helpers/vscode-preview/preview.cjs');
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-context-send-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'safe.ts');await writeFile(file,'untouched disk');
  let selectionText='visible selection',answer:string|undefined,alter=false;
  const pos=(character:number)=>({line:0,character});
  const doc={uri:{scheme:'file',fsPath:file},version:1,offsetAt:(p:{character:number})=>p.character,getText:()=>selectionText};
  const editor={document:doc,selection:{start:pos(0),end:pos(15),isEmpty:false}};
  const token='b'.repeat(64),taskId='5ea19ce5-6f71-4d16-8c89-7bbc8be9e11a',sent:string[]=[];
  const commands=new Map<string,()=>Promise<void>>();
  const host={
    workspace:{isTrusted:true,getWorkspaceFolder:()=>({uri:{scheme:'file',fsPath:root}})},
    languages:{getDiagnostics:()=>[]},
    EventEmitter:class {event=()=>{};fire(){}},
    TreeItem:class {},
    TreeItemCollapsibleState:{Expanded:2,None:0},
    commands:{registerCommand(name:string,run:()=>Promise<void>){commands.set(name,run);return {dispose(){}};}},
    window:{
      activeTextEditor:editor,createTreeView:()=>({dispose(){}}),showInputBox:async()=>'Explain selected text',
      showWarningMessage:async()=>{
        if(alter){doc.version++;selectionText='changed content';}
        return answer;
      },
    },
  };
  activatePreview(host,{subscriptions:[],secrets:{get:async()=>token}},
    async()=>({id:taskId,children:[]}),undefined,undefined,undefined,async(text:string)=>{
      sent.push(text);return {id:taskId,state:'queued',duplicate:false};
    });
  const send=commands.get('rundo.preview.submitSelection')!;
  await send();assert.equal(sent.length,0);
  answer='Submit with selection';alter=true;
  await send();assert.equal(sent.length,0);
  alter=false;await send();
  assert.equal(sent.length,1);
  assert.match(sent[0],/Explain selected text[\s\S]*changed content/);
  assert.doesNotMatch(sent[0],/untouched disk/);
});
