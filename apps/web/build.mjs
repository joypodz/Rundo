import {fileURLToPath} from 'node:url';
import {build,normalizePath} from 'vite';
import * as client from './src/chat/browser-sources.ts';

// Capture the same JS fragments as the source server before the SSR bundler can
// rename bindings, introduce helpers or change Function#toString results.
const fragments=normalizePath(fileURLToPath(new URL('./src/chat/browser-sources.ts',import.meta.url)));
const code=Object.entries(client).map(([name,source])=>{
  if(typeof source!=='string')throw new TypeError(`Expected a browser script for ${name}`);
  return `export const ${name}=${JSON.stringify(source)};`;
}).join('\n');

await build({
  configFile:false,
  root:fileURLToPath(new URL('.',import.meta.url)),
  plugins:[{
    name:'rundo-browser-sources',
    enforce:'pre',
    load(id){if(id===fragments)return code;},
  }],
  build:{ssr:'src/workspace/assets.ts'},
});
