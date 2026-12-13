import {build} from 'tsup';
import {execFileSync} from 'node:child_process';
import {isBuiltin} from 'node:module';
import {createHash} from 'node:crypto';
import {chmod,copyFile,mkdir,mkdtemp,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {basename,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import options from './tsup.config.ts';
import {releaseNotices} from './release-notices.mjs';
import * as browser from '../web/src/chat/browser-sources.ts';

process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const {name,version}=await json('package.json'),root=await json('../../package.json');
const pkg=resolve('../../node_modules/@agentclientprotocol/codex-acp');
const pinned=await json(join(pkg,'package.json'));
if(pinned.name!=='@agentclientprotocol/codex-acp'||root.devDependencies[pinned.name]!==pinned.version||
   pinned.license!=='Apache-2.0'||pinned.main!=='dist/index.js')throw Error('Unexpected ACP distribution');
const entry=join(pkg,pinned.main),bridge=await readFile(entry);
const sha=data=>createHash('sha256').update(data).digest('hex');
const directory=resolve('../../dist/npm');
await mkdir(directory,{recursive:true});
const temp=await mkdtemp(join(directory,'.pack-')),stage=join(temp,'package');
try{
  // The thin administrative build retains its own size and import gate. This
  // independent distribution also includes the loopback runtime and browser.
  await build({...options,config:false,splitting:true,outDir:stage,banner:{
      js:'import { createRequire as rundoRequire } from "node:module";const require=rundoRequire(import.meta.url);',
    },esbuildOptions(o){o.absWorkingDir=process.cwd();o.chunkNames='part-[hash]';},
    entry:{application:'../server/src/terminal/installed.ts',management:'src/production-cli.ts',
      'plugin-inventory-child':'../server/src/runtime/plugin-inventory-child.ts'},
    define:{'process.env.WS_NO_BUFFER_UTIL':'"1"','process.env.WS_NO_UTF_8_VALIDATE':'"1"',RUNDO_BRIDGE_SHA256:JSON.stringify(sha(bridge))},
    esbuildPlugins:[...options.esbuildPlugins,{name:'rundo-browser-sources',setup(b){
      // Optional terminal colour probing from debug is disabled for the headless SDK.
      b.onResolve({filter:/^supports-color$/},a=>a.importer.endsWith('/debug/src/node.js')?
        {path:a.path,namespace:'no-color'}:undefined);
      b.onLoad({filter:/.*/,namespace:'no-color'},()=>({contents:'module.exports=false',loader:'js'}));
      b.onLoad({filter:/[\\/]chat[\\/]browser-sources\.ts$/},()=>({
        loader:'js',contents:Object.entries(browser).map(([key,value])=>{
          if(typeof value!=='string')throw Error('Unexpected browser fragment');
          return 'export const '+key+'='+JSON.stringify(value)+';';
        }).join('\n'),
      }));
    }}],
  });
  const graph=await json(join(stage,'metafile-esm.json'));
  if(Object.keys(graph.inputs).some(path=>/(^|\/)(tests?|fixtures|mock[^/]*|scripts)\//.test(path)&&!path.includes('node_modules/')))
    throw Error('Non-production inputs in installer');
  const emitted=new Set(Object.keys(graph.outputs));
  for(const output of Object.values(graph.outputs))for(const item of output.imports)
    if(item.external?!isBuiltin(item.path):!emitted.has(item.path))throw Error('Unexpected runtime import: '+item.path);
  const parts=[...emitted].map(n=>basename(n)).filter(n=>/^part-[A-Z0-9]+\.mjs$/.test(n)).sort();
  if(emitted.size!==parts.length+3)throw Error('Unexpected installer output: '+[...emitted].join(','));
  await writeFile(join(stage,'THIRD_PARTY_NOTICES.txt'),await releaseNotices(graph,entry,bridge));
  await writeFile(join(stage,'codex-acp.mjs'),bridge);
  await copyFile('launcher.mjs',join(stage,'rundo.mjs'));
  await chmod(join(stage,'rundo.mjs'),0o755);
  await copyFile('INSTALL.md',join(stage,'README.md'));
  const files=['rundo.mjs','application.mjs','management.mjs','plugin-inventory-child.mjs','codex-acp.mjs','THIRD_PARTY_NOTICES.txt',...parts];
  const manifest={name,version:version+'-preview.1',description:'Rundo local Agent web app and CLI',private:true,license:'UNLICENSED',
    type:'module',engines:root.engines,os:['darwin','linux'],bin:{rundo:'./rundo.mjs'},files};
  await writeFile(join(stage,'package.json'),JSON.stringify(manifest,null,2)+'\n');
  const [result]=JSON.parse(execFileSync('npm',['pack','--json','--offline','--ignore-scripts','--pack-destination',temp],
    {cwd:stage,encoding:'utf8',env:{HOME:temp,PATH:process.env.PATH,TMPDIR:temp,npm_config_update_notifier:'false'}}));
  const allowed=[...files,'README.md','package.json'].sort();
  if(!result||JSON.stringify(result.files.map(f=>f.path).sort())!==JSON.stringify(allowed)||
    result.filename!==basename(result.filename)||result.size>4_000_000)throw Error('npm package boundary failed');
  const file=join(directory,result.filename);
  await rename(join(temp,result.filename),file);
  console.log(JSON.stringify({name,version:manifest.version,file:'dist/npm/'+result.filename,bytes:result.size,
    sha256:sha(await readFile(file)),bridge:pinned.version,files:allowed}));
}finally{await rm(temp,{recursive:true,force:true});}
