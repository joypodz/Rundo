import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import test from 'node:test';

test('Qoder offline proof requires explicit isolated mode and never accepts relative or extra arguments',async()=>{
  const script=fileURLToPath(new URL('../scripts/qoder-offline-initialize-proof.ts',import.meta.url));
  const run=(...args:string[])=>promisify(execFile)(process.execPath,[script,...args],{timeout:3500});
  assert.match((await run('--help')).stdout,/--isolated-runner.*--preflight/);
  for(const args of [
    [],['--archive','/tmp/pinned.tgz'],['--isolated-runner','--archive','pinned.tgz'],
    ['--isolated-runner','--preflight','additional'],
  ])await assert.rejects(run(...args),/用法/);
});
