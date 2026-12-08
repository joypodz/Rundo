import assert from 'node:assert/strict';
import {WebChannelSource} from '../packages/protocol/src/index.ts';
import {makeWebScript,webCss,webHtml} from '../apps/web/src/workspace.ts';

// The Vite output and the Mock server must agree before using built assets.
const built=await import(new URL('../apps/web/dist/workspace.js',import.meta.url).href);
assert.equal(built.webHtml,webHtml);
assert.equal(built.webCss,webCss);
assert.equal(built.makeWebScript(WebChannelSource),makeWebScript(WebChannelSource));
assert.match(webHtml,/<header>.*id="web-pulse".*<\/header>/);
assert.match(webHtml,/<nav class="workspace-nav"[^>]+>.*href="#canvas-heading".*<\/nav>/);
console.log('React shell / Vite build: HTML, CSS and browser controller match the Mock service.');
