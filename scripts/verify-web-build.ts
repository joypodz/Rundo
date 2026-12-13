import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {WebChannelSource} from '../tests/helpers/protocol/preview.ts';
import {runtimeHtml,runtimeCss,runtimeJs} from '../apps/web/src/workspace/assets.ts';
import {agentChatHtml,agentChatCss,agentChatScript,runtimeChatSurface} from '../apps/web/src/chat/assets.ts';
import {makeWebScript,webCss,webHtml,webPage} from '../tests/helpers/web/workspace.ts';

// The production bundle is independent of the rehearsal and contains no fixture routes.
const runtimeBundle=new URL('../apps/web/dist/assets.js',import.meta.url);
const runtime=await import(runtimeBundle.href);
assert.equal(runtime.runtimeHtml,runtimeHtml);
assert.equal(runtime.runtimeCss,runtimeCss);
assert.equal(runtime.runtimeJs,runtimeJs);
assert.doesNotThrow(()=>new vm.Script(runtime.runtimeJs));
assert.match(runtimeHtml,/href="\/chat"/);
const chat=runtime.agentChatHtml(runtime.runtimeChatSurface);
assert.equal(chat,agentChatHtml(runtimeChatSurface));
assert.equal(runtime.agentChatCss,agentChatCss);
assert.match(chat,/href="\/assets\/chat\.css"/);
assert.match(chat,/src="\/assets\/chat\.js"/);
assert.match(chat,/<a class="rail-item workspace-link" href="\/" target="_blank" rel="noopener">/);
for(const key of ['chat-message','chat-activity','chat-extensions','chat-pages','chat-progress'])
  assert.equal(chat.split('id="'+key+'"').length,2,'Missing or duplicate '+key);
assert.deepEqual(runtime.runtimeChatSurface,runtimeChatSurface);
for(const surface of [runtimeChatSurface,{...runtimeChatSurface,modelChat:true}]){
  assert.equal(runtime.agentChatHtml(surface),agentChatHtml(surface));
  const script=runtime.agentChatScript(surface);
  assert.equal(script,agentChatScript(surface));
  assert.doesNotThrow(()=>new vm.Script(script));
}
assert.doesNotMatch(await readFile(runtimeBundle,'utf8'),/\/v1\/mock\/|\/__test\/|RUNDO_MOCK_/);

// The Vite output and the Mock server must agree before using built assets.
const built=await import(new URL('../tests/helpers/web/dist/workspace.js',import.meta.url).href);
assert.equal(built.webHtml,webHtml);
assert.equal(built.webCss,webCss);
assert.equal(built.makeWebScript(WebChannelSource),makeWebScript(WebChannelSource));
assert.equal(built.makeWebScript(WebChannelSource,true),makeWebScript(WebChannelSource,true));
assert.equal(built.webPage(true),webPage(true));
assert.match(webPage(true),/<script src="\/web-inbox.js" defer><\/script><script src="\/web.js" defer>/);
assert.doesNotMatch(webPage(),/web-inbox\.js/);
assert.match(webPage(true),/href="\/web\.css"[^>]*>[\s\S]*href="\/web-theme\.css"[^>]*>\s*<main class="rundo-web-built">/);
assert.doesNotMatch(webPage(),/web-theme\.css|rundo-web-built/);
const style=await readFile(new URL('../tests/helpers/web/dist/web-theme.css',import.meta.url),'utf8');
assert.match(style,/\.rundo-web-built\s+\.rundo-action\s*\{/);
assert.match(style,/:focus-visible\s*\{/);
assert.match(style,/min-height\s*:/);
assert.doesNotMatch(style.replace(/\/\*[\s\S]*?\*\//g,''),/@(?:apply|import)|https?:\/\/[^\s*)]+/);
const inboxBundle=await readFile(new URL('../tests/helpers/web/dist/web-inbox.js',import.meta.url),'utf8');
const sandbox=vm.createContext({console,TextEncoder,TextDecoder,URL,setTimeout,clearTimeout,queueMicrotask});
vm.runInContext(inboxBundle,sandbox);
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mount',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountTaskApproval',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountTimeline',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountComposerPreference',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountApprovalPreference',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountDepthPreference',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountActionLimit',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountWatchdog',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountBudgetPreference',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountTemplatePreference',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountPlan',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountTree',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountSettings',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountArtifacts',sandbox),'function');
assert.match(webHtml,/<header>.*id="web-pulse".*<\/header>/);
assert.match(webHtml,/<nav class="workspace-nav"[^>]+>.*href="#canvas-heading".*<\/nav>/);
console.log('React shell / Vite build: assets match the Mock service and both client views loaded.');
