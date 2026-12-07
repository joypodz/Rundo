import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../src/',import.meta.url));
const layers={
  core:['core'],config:['config'],storage:['storage','core'],
  agents:['agents','core','config'],channels:['channels','core','config','storage']
};
const entrypoints=['main.ts','web-dev.ts','web.ts'];

test('目录与依赖方向：入口留在顶层，核心逻辑不依赖 SQLite、Channel 或具体 Agent',async()=>{
  const files=(await readdir(root,{withFileTypes:true})).map(e=>e.name).sort();
  assert.deepEqual(files,[...Object.keys(layers),...entrypoints].sort());
  for(const [layer,allowed] of Object.entries(layers)){
    const directory=resolve(root,layer);
    for(const file of await readdir(directory,{recursive:true})){
      if(!file.endsWith('.ts'))continue;
      const location=resolve(directory,file), source=await readFile(location,'utf8');
      // Static imports/exports, side-effect imports, and literal dynamic imports.
      for(const match of source.matchAll(/(?:\bfrom\s+|\bimport\s*(?:\(\s*)?)['`]([.][^'`]+)['`]|(?:\bfrom\s+|\bimport\s*(?:\(\s*)?)"([.][^"]+)"/g)){
        const target=relative(root,resolve(dirname(location),match[1]??match[2])).split(sep)[0];
        assert.ok(allowed.includes(target),`${layer}/${file} cannot import ${match[1]??match[2]}`);
      }
      if(layer==='core')assert.doesNotMatch(source,/['"]node:(?:sqlite|http|child_process)['"]/);
    }
  }
});
