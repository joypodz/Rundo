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
};
