import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmod,link,mkdir,mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {expect,it} from 'vitest';

const run=promisify(execFile);
const loader=new URL('../../packages/sdk/src/load-directory.ts',import.meta.url).href;
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const selected=(name:string)=>`import {state} from './helper.js';
export default {id:'selected',apiVersion:1,setup(ctx){
  ctx.registerDriver('${name}',{capabilities:{protocolVersion:1,execution:'hosted',recoveryLookup:false,cancellation:false},
    async start(){return {externalId:'fixture'};},async getStatus(){return {state};}});
}};`;

// Exercise Node's native file-URL resolution/cache, not a transformed Vite module graph.
function child(root:string,pins:unknown[],source:string){
  return run(process.execPath,['--input-type=module','-e',`
    const {loadRundoPlugins}=await import(process.argv[1]);
    const pins=JSON.parse(process.argv[2]),env={RUNDO_PLUGINS_DIR:process.argv[3]};
    const load=pin=>loadRundoPlugins(env,pin);
    ${source}`,loader,JSON.stringify(pins),root],{env:{},timeout:5000});
}
async function fixture(fn:(base:string,plugins:string)=>Promise<void>){
  const base=await realpath(await mkdtemp(join(tmpdir(),'rundo-pin-'))),plugins=join(base,'plugins');
  try{await mkdir(plugins,{mode:0o700});await fn(base,plugins);}
  finally{await rm(base,{recursive:true,force:true});}
}

it.skipIf(process.platform==='win32')('a pin imports only its selected entry; explicit inventory still discovers all plugins',async()=>{
  await fixture(async(base,plugins)=>{
    const marker=join(base,'sibling-evaluated'),source=selected('v1');
    await writeFile(join(plugins,'selected.mjs'),source);
    await writeFile(join(plugins,'helper.js'),"export const state='running';");
    await writeFile(join(plugins,'sibling.mjs'),`import {writeFileSync} from 'node:fs';
      writeFileSync(${JSON.stringify(marker)},'loaded');
      export default {id:'sibling',apiVersion:1,setup(ctx){ctx.registerAuthProvider('legacy',{async authenticate(){}});}};`);
    const pin={pluginId:'selected',sha256:sha(source)};
    const result=await child(plugins,[pin],`const r=await load(pins[0]);console.log(JSON.stringify([
      r.list().map(x=>x.id),await r.get('driver','selected:v1').getStatus('fixture')]));`);
    expect(JSON.parse(result.stdout)).toEqual([['selected:v1'],{state:'running'}]);
    await expect(readFile(marker)).rejects.toMatchObject({code:'ENOENT'});
    const inventory=await child(plugins,[],`console.log(JSON.stringify((await load()).list().map(x=>x.id)));`);
    expect(JSON.parse(inventory.stdout)).toEqual(['selected:v1','sibling:legacy']);
    expect(await readFile(marker,'utf8')).toBe('loaded');
  });
});

it.skipIf(process.platform==='win32')('rejects mismatched bytes, escaping names, linked entries and unsafe modes before evaluation',async()=>{
  await fixture(async(base,plugins)=>{
    const marker=join(base,'entry-evaluated');
    const source=`import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(marker)},'loaded');
      export default {id:'outside',apiVersion:1,setup(){}};`;
    const outside=join(base,'outside.mjs');
    await writeFile(outside,source);
    await writeFile(join(plugins,'mismatch.mjs'),source);
    await symlink(outside,join(plugins,'sym.mjs'));
    await link(outside,join(plugins,'hard.mjs'));
    await writeFile(join(plugins,'writable.mjs'),source);await chmod(join(plugins,'writable.mjs'),0o666);
    const pins=['mismatch','../outside','sym','hard','writable','absent'].map(pluginId=>({
      pluginId,sha256:pluginId==='mismatch'?'0'.repeat(64):sha(source),
    }));
    const denied=await child(plugins,pins,`for(const p of pins){
      try{await load(p);console.log('accepted');}catch(error){console.log(error.message);}
    }`);
    expect(denied.stdout.trim().split('\n')).toEqual(pins.map(()=>'扩展加载或注册失败'));
    await expect(readFile(marker)).rejects.toMatchObject({code:'ENOENT'});
  });
});

it.skipIf(process.platform==='win32')('changing the pinned entry at the same path cannot reuse an older cached registration',async()=>{
  await fixture(async(_base,plugins)=>{
    const path=join(plugins,'selected.mjs'),first=selected('v1'),next=selected('v2');
    await writeFile(path,first);await writeFile(join(plugins,'helper.js'),"export const state='running';");
    const pins=[first,next].map(text=>({pluginId:'selected',sha256:sha(text)}));
    const result=await child(plugins,pins,`
      const {writeFile}=await import('node:fs/promises');
      const first=await load(pins[0]);await writeFile(${JSON.stringify(path)},${JSON.stringify(next)});
      const next=await load(pins[1]);console.log(JSON.stringify([first,next].map(r=>r.list()[0].name)));`);
    expect(JSON.parse(result.stdout)).toEqual(['v1','v2']);
  });
});
