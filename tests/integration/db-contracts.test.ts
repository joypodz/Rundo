import {execFile} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {expect,it} from 'vitest';

const run=promisify(execFile);
const cwd=fileURLToPath(new URL('../../packages/db',import.meta.url));

it('runs the existing SQLite and PGlite package contracts with the Node test runner',async()=>{
  const files=(await readdir(new URL('../../packages/db/test/',import.meta.url)))
    .filter(file=>file.endsWith('.test.ts')).sort();
  expect(files.length).toBeGreaterThan(0);
  // Keep Node's per-file isolation for native SQLite and PGlite fixtures.
  try{
    await run(process.execPath,['--test',...files.map(file=>'test/'+file)],{cwd,timeout:60_000});
  }catch(error){
    throw Error('Database contracts failed:\n'+(error as {stdout?:string}).stdout,{cause:error});
  }
},65_000);
