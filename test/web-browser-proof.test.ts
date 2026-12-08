import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import test from 'node:test';

const entry=fileURLToPath(new URL('../scripts/web-browser-proof.ts',import.meta.url));
const run=(...args:string[])=>promisify(execFile)(process.execPath,[entry,...args],{timeout:4000});

test('browser proof never tries to download Chromium and requires an explicit isolated runner',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-browser-check-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  assert.match((await run('--help')).stdout,/--isolated-runner/);
  await assert.rejects(run('--browser','/bin/sh'),/用法/);
  await assert.rejects(run('--isolated-runner','--playwright-root',dir,'--browser','relative-browser'),/用法/);
  await assert.rejects(run('--isolated-runner','--playwright-root',dir,'--browser',join(dir,'missing')),error=>{
    assert.ok(error instanceof Error);
    assert.match(error.message,/Chromium|独立 Linux|非 root/);
    assert.doesNotMatch(error.message,/"planAndApproval":true|download/);
    return true;
  });
});
