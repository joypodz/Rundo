import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import test from 'node:test';
import {sampleWorkbook} from '../../../scripts/sample-workbook.ts';
import {previewWorkbook} from '../../helpers/server/legacy-preview/mock-workbook.ts';

const entry=fileURLToPath(new URL('../../../scripts/postgres-preview-proof.ts',import.meta.url));
const run=(args:string[],env:NodeJS.ProcessEnv={})=>promisify(execFile)(process.execPath,[entry,...args],{timeout:3000,env});

test('PostgreSQL preview proof gates the real process behind explicit synthetic loopback opt-in',async()=>{
  assert.match((await run(['--help'])).stdout,/--isolated-synthetic.*--abrupt-writer/);
  await assert.rejects(run(['--abrupt-writer']),/用法/);
  await assert.rejects(run(['--mock-steering']),/用法/);
  await assert.rejects(run(['--schedule-snapshots']),/用法/);
  await assert.rejects(run(['--isolated-synthetic','--abrupt-writer','extra']),/用法/);
  await assert.rejects(run(['--isolated-synthetic','--abrupt-writer']),/合成密码/);
  await assert.rejects(run([], {RUNDO_PG_PROOF_PORT:'5432',RUNDO_PG_PROOF_PASSWORD:'a'.repeat(32)}),/用法/);
  await assert.rejects(run(['--isolated-synthetic']),/合成密码/);
  await assert.rejects(run(['--isolated-synthetic'], {RUNDO_PG_PROOF_PORT:'0',RUNDO_PG_PROOF_PASSWORD:'a'.repeat(32)}),/合成密码/);
});

test('proof variant remains readable but has distinct bytes for the digest isolation assertion',()=>{
  const original=sampleWorkbook(),different=sampleWorkbook('different');
  assert.notDeepEqual(original,different);
  const a=previewWorkbook(original),b=previewWorkbook(different);
  assert.equal(a.sheet,b.sheet);
  assert.equal(a.rows[0]?.cells[0]?.value,'模拟值');
  assert.equal(b.rows[0]?.cells[0]?.value,'第二份固定模拟值');
});
