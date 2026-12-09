import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import test from 'node:test';
import {listenFixtureWeb} from '../../helpers/contract/loopback-web.ts';

const entry=fileURLToPath(new URL('../../../scripts/web-browser-proof.ts',import.meta.url));
const run=(...args:string[])=>promisify(execFile)(process.execPath,[entry,...args],{timeout:4000});

test('browser proof never tries to download Chromium and requires an explicit isolated runner',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-browser-check-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const help=(await run('--help')).stdout;
  assert.match(help,/--isolated-runner/);assert.match(help,/--synthetic-acp/);assert.match(help,/--synthetic-overlap/);assert.match(help,/--synthetic-acp-choice/);
  await assert.rejects(run('--synthetic-overlap'),/用法/);
  await assert.rejects(run('--browser','/bin/sh'),/用法/);
  await assert.rejects(run('--isolated-runner','--playwright-root',dir,'--browser','/bin/sh','--unrecognized'),/用法/);
  await assert.rejects(run('--isolated-runner','--playwright-root',dir,'--browser','relative-browser'),/用法/);
  await assert.rejects(run('--isolated-runner','--playwright-root',dir,'--browser',join(dir,'missing')),error=>{
    assert.ok(error instanceof Error);
    assert.match(error.message,/Chromium|独立 Linux|非 root/);
    assert.doesNotMatch(error.message,/"planAndApproval":true|download/);
    return true;
  });
});

test('browser fixture on loopback denies forwarded or cross-origin requests before dispatch',async t=>{
  let visits=0;
  const fixture=await listenFixtureWeb({fetch(){visits++;return Response.json({synthetic:true});}},true);
  t.after(fixture.close);
  assert.equal((await fetch(fixture.origin+'/fixture',{headers:{origin:'https://fixture.invalid'}})).status,403);
  assert.equal((await fetch(fixture.origin+'/fixture',{headers:{'x-forwarded-host':'fixture.invalid'}})).status,403);
  assert.equal(visits,0);
  const result=await fixture.request('/fixture');
  assert.deepEqual(await result.json(),{synthetic:true});
  assert.equal(visits,1);
});
