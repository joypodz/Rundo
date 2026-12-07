import assert from 'node:assert/strict';
import {mkdtemp,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

const {selectionSnapshot,contextHtml}=createRequire(import.meta.url)('../extensions/vscode/context-preview.cjs');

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
  const html=contextHtml(snapshot);
  assert.match(html,/default-src 'none'/);
  assert.match(html,/&lt;script&gt;synthetic text/);
  assert.doesNotMatch(html,/<script>|private diagnostic text|on-disk fixture|outside selection/);
});
