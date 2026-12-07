'use strict';
const assert=require('node:assert/strict');
const {readFile,writeFile}=require('node:fs/promises');
const {fetchTree,fetchTrace}=require('../preview.cjs');
const {readLocalToken}=require('../local-token.cjs');
const {followTask}=require('../task-follow.cjs');
const manifest=require('../package.json');

// Loaded by an explicit Extension Development Host, not by the normal extension.
exports.run=async function run(){
  const vscode=require('vscode');
  const config=JSON.parse(await readFile(process.env.RUNDO_EDITOR_FIXTURE,'utf8'));
  assert.equal(config.v,1);
  assert.ok(Number.isInteger(config.port)&&config.port>0&&config.port<=65535);
  assert.match(config.taskId,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  const extension=vscode.extensions.getExtension(manifest.publisher+'.'+manifest.name);
  assert.ok(extension,'Rundo extension must be present in the development host');
  await extension.activate();
  assert.equal(extension.isActive,true);
  const commands=await vscode.commands.getCommands(true);
  for(const contribution of manifest.contributes.commands)assert.ok(commands.includes(contribution.command));
  const token=await readLocalToken(config.tokenFile);
  const tree=await fetchTree(config.taskId,token,config.port);
  assert.equal(tree.id,config.taskId);
  assert.equal(tree.state,'cancelled');
  const trace=await fetchTrace(config.taskId,token,config.port);
  const observed=[];
  const followed=await followTask(config.taskId,token,{port:config.port,signal:AbortSignal.timeout(7000),onRow:row=>observed.push(row)});
  assert.equal(followed.result,'terminal');
  assert.equal(JSON.stringify(observed),JSON.stringify(trace));
  await vscode.commands.executeCommand('rundo.preview.forget');
  await writeFile(config.proofFile,JSON.stringify({v:1,editorVersion:vscode.version,activated:true,commands:true,
    loopbackTree:true,loopbackFollow:true,forgetCommandInvoked:true,secretStorageImportVerified:false,visualUiVerified:false}),
    {flag:'wx',mode:0o600});
};
