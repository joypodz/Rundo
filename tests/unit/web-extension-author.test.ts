import {it,expect} from 'vitest';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {webExtensionV1} from '../../packages/protocol/src/web-extension.ts';

const cli=fileURLToPath(new URL('../../scripts/check-web-extension.ts',import.meta.url));
const example=fileURLToPath(new URL('../../examples/web-extensions/weekly-review.json',import.meta.url));
function run(arg:string){
  return spawnSync(process.execPath,[cli,arg],{encoding:'utf8',env:{LANG:'C'},timeout:4000});
}

it('exports the current closed manifest contract for editors without adding install permissions',()=>{
  const result=run('--schema');
  expect(result.status).toBe(0);
  const schema=JSON.parse(result.stdout);
  expect(schema).toEqual(webExtensionV1.toJSONSchema({target:'draft-7'}));
  expect(schema.additionalProperties).toBe(false);
  expect(schema.properties.actions.maxItems).toBe(4);
  expect(schema.properties.actions.items.oneOf.map((s:{properties:{type:{const:string}}})=>s.properties.type.const)).toEqual(['draft','activity']);
  expect(schema.properties.actions.items.oneOf.every((s:{additionalProperties:boolean})=>s.additionalProperties===false)).toBe(true);
  expect(schema.properties.actions.items.oneOf[0].properties.alsoIn.const).toBe('task.input');
  const sample=run(example);
  expect(sample.status).toBe(0);
  expect(JSON.parse(sample.stdout)).toMatchObject({id:'example.weekly-review',actions:2});
});
it('reports the offending location but omits unknown names, draft content and values',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-author-'));
  try{
    const file=join(dir,'draft.json');
    const sample=JSON.parse(await readFile(example,'utf8'));
    sample.actions[0].privateFieldName='synthetic secret';
    sample.actions[0].text='private draft';
    sample.actions[0].preference.choices[1].label=sample.actions[0].preference.choices[0].label;
    await writeFile(file,JSON.stringify(sample));
    const result=run(file);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('manifest.actions[0].preference.choices');
    expect(result.stderr).toContain('manifest.actions[0] (unrecognized_keys)');
    expect(result.stderr).not.toMatch(/privateFieldName|synthetic secret|private draft/);
    await writeFile(file,new Uint8Array([0xed,0xa0,0x80]));
    const bad=run(file);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('UTF-8');
  }finally{await rm(dir,{recursive:true,force:true});}
});
