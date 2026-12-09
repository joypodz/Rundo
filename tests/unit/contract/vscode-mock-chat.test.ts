import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import test from 'node:test';
const {mockChatHtml,registerMockChat}=createRequire(import.meta.url)('../../helpers/vscode-preview/mock-chat.cjs');

test('editor Mock chat webview sends only typed text, cannot carry auth or arbitrary commands, and clears on reset',async()=>{
  type Provider={resolveWebviewView:(view:unknown)=>void};
  type Receiver=(data:unknown)=>Promise<void>;
  let provider:Provider|undefined,receiver:Receiver|undefined,disposed:()=>void=()=>{};
  const sent:unknown[]=[],requests:unknown[]=[];
  const workspace={isTrusted:true};
  const host={workspace,window:{registerWebviewViewProvider(name:string,p:Provider){assert.equal(name,'rundo.mockChat');provider=p;return {dispose(){}};}}};
  const chat=registerMockChat(host,{subscriptions:[]},async(text:string,report:(x:object)=>void)=>{
    requests.push(text);report({message:'Mock accepted',clear:true});
  });
  const webview={html:'',options:undefined,
    onDidReceiveMessage(run:Receiver){receiver=run;return {dispose(){}};},
    postMessage(msg:unknown){sent.push(msg);return Promise.resolve(true);},
  };
  assert.ok(provider);
  provider.resolveWebviewView({webview,onDidDispose(run:()=>void){disposed=run;}});
  assert.deepEqual(webview.options,{enableScripts:true,localResourceRoots:[]});
  assert.match(webview.html,/default-src 'none'; script-src 'nonce-/);
  assert.doesNotMatch(webview.html,/https?:\/\/|localStorage/);
  assert.throws(()=>mockChatHtml('not valid'));
  await receiver!({type:'execute',text:'fixture'});
  await receiver!({type:'submit-mock',text:'should refuse',token:'forged'});
  workspace.isTrusted=false;await receiver!({type:'submit-mock',text:'untrusted'});
  workspace.isTrusted=true;await receiver!({type:'submit-mock',text:'typed explicit'});
  assert.deepEqual(requests,['typed explicit']);
  assert.deepEqual(sent,[{type:'mock-status',message:'Mock accepted',clear:true}]);
  chat.clear();assert.deepEqual(sent.at(-1),{type:'reset'});
  disposed();await receiver!({type:'submit-mock',text:'from stale view'});
  assert.deepEqual(requests,['typed explicit']);
});
