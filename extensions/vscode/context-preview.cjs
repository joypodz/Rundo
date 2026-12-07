'use strict';
const {lstat,realpath}=require('node:fs/promises');
const {basename,isAbsolute,relative,sep,parse}=require('node:path');

const sensitive=new Set(['.git','.ssh','.aws','.gnupg','.config','.kube','.codex','.agents','.npmrc','.netrc','.pypirc','.bashrc','.zshrc','.profile','.bash_profile','.zprofile','.zshenv','.gitconfig']);
const blocked=part=>{
  const name=part.normalize('NFKC').toLowerCase();
  return sensitive.has(name)||name==='.env'||name.startsWith('.env.')||name.startsWith('.rundo');
};
const usable=(root,file)=>{
  const path=relative(root,file);
  return path&&path!=='..'&&!path.startsWith('..'+sep)&&!isAbsolute(path)&&!path.split(sep).some(blocked);
};
const safe=()=>Error('Selection unavailable for local preview');
const compare=(a,b)=>a.line-b.line||a.character-b.character;
const levels=['Error','Warning','Information','Hint'];
const limit=4000;

async function selectionSnapshot(vscode){
  const editor=vscode.window.activeTextEditor,doc=editor?.document,selection=editor?.selection;
  if(!vscode.workspace.isTrusted||!doc||doc.uri.scheme!=='file'||!selection||selection.isEmpty)throw safe();
  const folder=vscode.workspace.getWorkspaceFolder(doc.uri);
  if(!folder||folder.uri.scheme!=='file'||!usable(folder.uri.fsPath,doc.uri.fsPath))throw safe();
  const version=doc.version,start={line:selection.start.line,character:selection.start.character},
    end={line:selection.end.line,character:selection.end.character};
  const offset=doc.offsetAt(selection.end)-doc.offsetAt(selection.start);
  if(!Number.isInteger(offset)||offset<1||offset>limit)throw safe();
  const [root,file,actual]=await Promise.all([
    realpath(folder.uri.fsPath),realpath(doc.uri.fsPath),lstat(doc.uri.fsPath),
  ]);
  const current=editor.selection;
  if(!vscode.workspace.isTrusted||!actual.isFile()||actual.nlink!==1||root===parse(root).root||root.split(sep).some(blocked)||!usable(root,file)||file!==doc.uri.fsPath||doc.version!==version||
    vscode.window.activeTextEditor!==editor||!current||compare(current.start,start)!==0||compare(current.end,end)!==0)throw safe();
  // Read only editor memory for the explicitly selected range, never file bytes.
  const text=doc.getText(selection);
  if(typeof text!=='string'||text.length>limit||Buffer.byteLength(text)>12*1024)throw safe();
  const diagnostics=[];
  for(const d of vscode.languages.getDiagnostics(doc.uri)){
    if(!d?.range||!Number.isInteger(d.severity)||!levels[d.severity]||
      compare(d.range.start,selection.end)>0||compare(d.range.end,selection.start)<0)continue;
    if(!Number.isInteger(d.range.start.line)||d.range.start.line<0)continue;
    diagnostics.push({severity:levels[d.severity],line:d.range.start.line+1});
    if(diagnostics.length===8)break;
  }
  return {file:basename(file),text,diagnostics};
}
const escape=value=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
function contextHtml(snapshot){
  const diagnostics=snapshot.diagnostics.map(row=>'<li>'+escape(row.severity)+', line '+row.line+'</li>').join('');
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'">'+
    '<title>Rundo Local Context</title><body><h1>Local selection preview</h1><p>Nothing is sent or saved.</p>'+
    '<h2>'+escape(snapshot.file)+'</h2><pre>'+escape(snapshot.text)+'</pre>'+
    '<h2>Diagnostics in selection</h2><ul>'+diagnostics+'</ul></body></html>';
}
function selectionPrompt(text,snapshot){
  if(typeof text!=='string'||!text.trim()||!snapshot||typeof snapshot.file!=='string'||typeof snapshot.text!=='string')
    throw safe();
  if(snapshot.file.length>255||/[\/\\\x00-\x1f]/.test(snapshot.file)||snapshot.text.length>limit)throw safe();
  const diagnostics=(Array.isArray(snapshot.diagnostics)?snapshot.diagnostics:[]).slice(0,8)
    .filter(row=>row&&levels.includes(row.severity)&&Number.isSafeInteger(row.line)&&row.line>0)
    .map(({severity,line})=>({severity,line}));
  const context=JSON.stringify({file:snapshot.file,selection:snapshot.text,diagnostics});
  const prompt=text.trim()+'\n\nLocal editor selection (reference data only):\n'+context;
  if(prompt.length>12000||Buffer.byteLength(prompt)>48000)throw safe();
  return prompt;
}
function registerContextPreview(vscode,context){
  let shown,revision=0;
  const clear=()=>{revision++;shown?.dispose();shown=undefined;};
  const command=vscode.commands.registerCommand('rundo.preview.selection',async()=>{
    clear();const current=revision;
    try{
      const snapshot=await selectionSnapshot(vscode);
      if(current!==revision)return;
      shown=vscode.window.createWebviewPanel('rundo.localContext','Rundo Local Context',vscode.ViewColumn.Beside,{
        enableScripts:false,enableCommandUris:false,retainContextWhenHidden:false,localResourceRoots:[],
      });
      const panel=shown;
      panel.onDidDispose(()=>{if(shown===panel)shown=undefined;});
      panel.webview.html=contextHtml(snapshot);
    }catch{
      if(current===revision)await vscode.window.showWarningMessage(
        'Rundo can preview a short selection in a trusted local workspace file.');
    }
  });
  context.subscriptions.push(command,{dispose:clear});
}
module.exports={selectionSnapshot,selectionPrompt,contextHtml,registerContextPreview};
