'use strict';

function localPort(value){
  return typeof value==='string'&&/^[1-9][0-9]{0,4}$/.test(value)&&Number(value)<=65535;
}

exports.activate=context=>{
  const vscode=require('vscode');
  context.subscriptions.push(vscode.commands.registerCommand('rundo.openChat',async()=>{
    const fallback=process.env.RUNDO_PORT;
    const port=await vscode.window.showInputBox({
      prompt:'Port of the local Rundo server',
      value:localPort(fallback)?fallback:undefined,
      validateInput:value=>localPort(value)?undefined:'Enter a port number between 1 and 65535.',
    });
    // Keep the destination on this machine; never load a URL from a workspace or send editor data.
    if(!localPort(port))return;
    if(!await vscode.env.openExternal(vscode.Uri.parse('http://127.0.0.1:'+port+'/chat'))){
      await vscode.window.showErrorMessage('Could not open Rundo chat in your browser.');
    }
  }));
  context.subscriptions.push(vscode.commands.registerCommand('rundo.localTaskStatus',async()=>{
    if(process.platform==='win32'){
      await vscode.window.showInformationMessage('Local task status via VS Code requires a Unix Rundo daemon.');
      return;
    }
    const {daemonTaskStatus,isTaskId}=require('./src/daemon-status.cjs');
    const id=await vscode.window.showInputBox({
      prompt:'Task UUID from your local Rundo workspace',
      validateInput:value=>isTaskId(value)?undefined:'Enter a Rundo task UUID.',
    });
    if(!isTaskId(id))return;
    try{
      const result=await daemonTaskStatus(id);
      await vscode.window.showInformationMessage('Rundo task: '+result.state+
        (result.cancellationRequested?' (stop requested)':''));
    }catch{
      await vscode.window.showErrorMessage('Could not read local task status. Check the daemon and task UUID.');
    }
  }));
};
