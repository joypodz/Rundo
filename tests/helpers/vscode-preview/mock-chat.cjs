'use strict';
const {randomBytes}=require('node:crypto');

function mockChatHtml(nonce){
  if(!/^[a-z0-9]{32}$/.test(nonce))throw Error('Invalid nonce');
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Rundo Mock Chat</title>
<style nonce="${nonce}">body{font:var(--vscode-font-size) var(--vscode-font-family)}textarea{box-sizing:border-box;width:100%;font:inherit}p{white-space:pre-wrap;overflow-wrap:anywhere}</style></head>
<body><h2>Local Mock Chat</h2><p>Only explicitly entered text is sent. No editor context is collected.</p>
<form id="compose" autocomplete="off"><label for="draft">Message</label>
<textarea id="draft" rows="4" maxlength="12000" required></textarea><button id="send">Submit local Mock task</button></form>
<p id="reply" role="status"></p>
<script nonce="${nonce}">
const host=acquireVsCodeApi(),form=document.getElementById('compose'),draft=document.getElementById('draft');
const send=document.getElementById('send'),reply=document.getElementById('reply');
form.addEventListener('submit',event=>{
  event.preventDefault();
  const text=draft.value.trim();
  if(!text||text.length>12000||send.disabled)return;
  send.disabled=true;reply.textContent='Submitting…';host.postMessage({type:'submit-mock',text});
});
window.addEventListener('message',({data})=>{
  if(data?.type==='reset'){draft.value='';reply.textContent='';send.disabled=false;return;}
  if(data?.type!=='mock-status'||typeof data.message!=='string'||data.message.length>220)return;
  reply.textContent=data.message;send.disabled=false;
  if(data.clear===true)draft.value='';
});
</script></body></html>`;
}

function registerMockChat(vscode,context,submit){
  if(typeof vscode.window.registerWebviewViewProvider!=='function')return {clear(){}};
  let current;
  const provider=vscode.window.registerWebviewViewProvider('rundo.mockChat',{
    resolveWebviewView(view){
      current=view;
      view.webview.options={enableScripts:true,localResourceRoots:[]};
      view.webview.html=mockChatHtml(randomBytes(16).toString('hex'));
      const receiver=view.webview.onDidReceiveMessage(async data=>{
        if(current!==view||vscode.workspace?.isTrusted!==true||!data||
          typeof data!=='object'||Array.isArray(data)||Object.keys(data).length!==2||
          data.type!=='submit-mock'||typeof data.text!=='string'||!data.text.trim()||data.text.length>12000)
          return;
        // The webview can supply only typed text. Credentials and all networking stay in the host.
        await submit(data.text,result=>{
          if(current===view)void view.webview.postMessage({type:'mock-status',...result});
        });
      });
      view.onDidDispose(()=>{receiver.dispose();if(current===view)current=undefined;});
    },
  });
  context.subscriptions.push(provider);
  return {clear(){if(current)void current.webview.postMessage({type:'reset'});}};
}
module.exports={mockChatHtml,registerMockChat};
