import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {WebChannelSource} from '../packages/protocol/src/index.ts';
import {makeWebScript,webCss,webHtml,webPage} from '../apps/web/src/workspace.ts';

// The Vite output and the Mock server must agree before using built assets.
const built=await import(new URL('../apps/web/dist/workspace.js',import.meta.url).href);
assert.equal(built.webHtml,webHtml);
assert.equal(built.webCss,webCss);
assert.equal(built.makeWebScript(WebChannelSource),makeWebScript(WebChannelSource));
assert.equal(built.makeWebScript(WebChannelSource,true),makeWebScript(WebChannelSource,true));
assert.equal(built.webPage(true),webPage(true));
assert.match(webPage(true),/<script src="\/web-inbox.js" defer><\/script><script src="\/web.js" defer>/);
assert.doesNotMatch(webPage(),/web-inbox\.js/);
const inboxBundle=await readFile(new URL('../apps/web/dist/web-inbox.js',import.meta.url),'utf8');
const sandbox=vm.createContext({console,TextEncoder,TextDecoder,URL,setTimeout,clearTimeout,queueMicrotask});
vm.runInContext(inboxBundle,sandbox);
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mount',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountPlan',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountTree',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountSettings',sandbox),'function');
assert.equal(vm.runInContext('typeof globalThis.rundoInboxView.mountArtifacts',sandbox),'function');
assert.match(webHtml,/<header>.*id="web-pulse".*<\/header>/);
assert.match(webHtml,/<nav class="workspace-nav"[^>]+>.*href="#canvas-heading".*<\/nav>/);
console.log('React shell / Vite build: assets match the Mock service and both client views loaded.');
