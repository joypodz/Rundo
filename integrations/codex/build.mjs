import {build} from 'esbuild';
import {readFile,writeFile,readdir} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
const pkg='plugins/rundo/';
const {version}=JSON.parse(await readFile(pkg+'plugin.json','utf8'));
if(version!==JSON.parse(await readFile('package.json','utf8')).version)throw Error('Plugin version mismatch');
// Do not inherit the enclosing checkout’s TypeScript emit settings.
const opts={tsconfigRaw:{},bundle:true,minify:true,legalComments:'inline',metafile:true,charset:'utf8',
  define:{RUNDO_PLUGIN_VERSION:JSON.stringify(version)}};
const app=await build({...opts,platform:'browser',target:'es2022',format:'iife',entryPoints:['src/view.mjs'],write:false});
const css=await build({...opts,entryPoints:['src/view.css'],write:false});
const logo=(await readFile(pkg+'assets/rundo-light.svg','utf8')).replace('#594286','currentColor');
const html=(await readFile('src/view.html','utf8'))
  .replace('/* CSS */',()=>css.outputFiles[0].text)
  .replaceAll('<!-- LOGO -->',()=>logo)
  .replace('/* APP */',()=>app.outputFiles[0].text.replaceAll(/<\/script/gi,'<\\/script'));
await writeFile(pkg+'view.html',html);
const server=await build({...opts,platform:'node',target:'node24',format:'esm',entryPoints:['src/index.mjs'],outfile:pkg+'index.mjs',
  banner:{js:'import{createRequire as __createRequire}from"node:module";const require=__createRequire(import.meta.url);'}});
const notices=new Map(),visited=new Set();
for(const file of [...Object.keys(server.metafile.inputs),...Object.keys(app.metafile.inputs)]){
  if(!file.startsWith('node_modules/'))continue;
  let dir=dirname(resolve(file));
  while(dir.includes('node_modules')){
    if(visited.has(dir))break;
    visited.add(dir);
    const all=await readdir(dir);
    const license=all.find(name=>/^licen[cs]e(\.(md|txt))?$/i.test(name));
    if(license&&all.includes('package.json')){
      const info=JSON.parse(await readFile(dir+'/package.json','utf8'));
      const id=info.name+'@'+info.version;
      if(!notices.has(id))notices.set(id,await readFile(dir+'/'+license,'utf8'));
      break;
    }
    dir=dirname(dir);
  }
}
await writeFile(pkg+'THIRD-PARTY-NOTICES.txt',[...notices].sort().map(([name,v])=>name+'\n'+v).join('\n\n'));
console.log('Built local Rundo MCP App with '+notices.size+' license notices.');
