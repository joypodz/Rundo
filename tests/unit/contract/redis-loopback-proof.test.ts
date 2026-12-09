import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import test from 'node:test';

const entry=fileURLToPath(new URL('../../../scripts/redis-loopback-proof.ts',import.meta.url));
const run=(...args:string[])=>promisify(execFile)(process.execPath,[entry,...args],{timeout:3500});

test('real Redis proof does not start anything when opt-in or executable is missing',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-redis-check-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  assert.match((await run('--help')).stdout,/--isolated-synthetic/);
  await assert.rejects(run('--redis','/bin/sh'),/用法/);
  await assert.rejects(run('--isolated-synthetic','--redis','relative-bin'),/用法/);
  await assert.rejects(run('--isolated-synthetic','--redis',join(dir,'missing')),error=>{
    assert.ok(error instanceof Error);
    assert.match(error.message,/找不到|Linux/);
    assert.doesNotMatch(error.message,/回环通过|requirepass/);
    return true;
  });
});
