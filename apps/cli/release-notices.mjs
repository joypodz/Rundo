import {dirname,join,resolve} from 'node:path';
import {readFile,readdir,realpath} from 'node:fs/promises';

// Collect the license files of actual imported server/CLI libraries and the
// libraries named by the upstream, already-bundled ACP entry. Never copy the
// optional native Codex distribution or its entire dependency tree.
export async function releaseNotices(graph,entry,bridge){
  const modules=new Map();
  async function include(directory){
    let path=await realpath(directory);
    while(path!==dirname(path)){
      const info=await readFile(join(path,'package.json'),'utf8').catch(()=>null);
      const pkg=info&&JSON.parse(info);
      if(pkg?.name&&pkg.version){
        modules.set(pkg.name+'@'+pkg.version,{path,pkg});return;
      }
      path=dirname(path);
    }
    throw Error('No package metadata for '+directory);
  }
  const sources=new Set(Object.values(graph.outputs).flatMap(o=>Object.keys(o.inputs)));
  const packages=new Set();
  for(const source of sources){
    const directory=resolve(source).match(/^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//)?.[1];
    if(directory)packages.add(directory);
  }
  for(const path of packages)await include(path);
  await include(dirname(entry));
  const required=new Set(Array.from(bridge.toString().matchAll(/^\/\/ node_modules\/((?:@[^/]+\/)?[^/]+)\//gm),m=>m[1]));
  const seen=new Set();
  async function upstream(dir){
    const path=await realpath(dir);
    if(seen.has(path))return;
    seen.add(path);
    const pkg=JSON.parse(await readFile(join(path,'package.json'),'utf8'));
    if(required.has(pkg.name)){await include(path);required.delete(pkg.name);}
    const prefix=dirname(pkg.name.startsWith('@')?dirname(path):path);
    for(const name of Object.keys(pkg.dependencies??{}).sort()){
      if(name==='@openai/codex')continue;
      const child=await realpath(join(prefix,name)).catch(()=>undefined);
      if(child)await upstream(child);
    }
  }
  await upstream(dirname(dirname(entry)));
  if(required.size)throw Error('Missing ACP dependency notices: '+[...required].join(', '));
  const missing=[];
  const lines=['Rundo local preview · Third-party notices',
    'The upstream @agentclientprotocol/codex-acp entry is included unchanged.',
    'Libraries are identified using the locked distribution. Codex itself is installed separately.',''];
  for(const [key,{path,pkg}] of [...modules].sort(([a],[b])=>a<b?-1:1)){
    const names=(await readdir(path)).filter(n=>/^(?:licen[sc]e|notice|copying)(?:[._-].+)?$/i.test(n)).sort();
    lines.push('======== '+key+' · '+pkg.license+' ========','');
    if(!names.length){
      const inline=pkg.license==='MIT'&&(await readFile(join(path,'README.md'),'utf8'))
        .match(/\(The MIT License\)[\s\S]+?OTHER DEALINGS IN THE SOFTWARE\./)?.[0];
      if(inline)lines.push(inline.replaceAll('&lt;','<').replaceAll('&gt;','>'),'');
      else missing.push([key,pkg.license]);
    }
    for(const name of names)lines.push((await readFile(join(path,name),'utf8')).trim(),'');
  }
  if(missing.length)throw Error('Missing license files: '+JSON.stringify(missing));
  return lines.join('\n');
}
