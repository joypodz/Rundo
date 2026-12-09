import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const entry=fileURLToPath(new URL('../../../packages/db/proof/core-postgres.ts',import.meta.url));
const run=(args:string[],env:NodeJS.ProcessEnv={})=>spawnSync(process.execPath,[entry,...args],
  {env,encoding:'utf8',timeout:6000});

test('native Drizzle proof requires explicit fixture-only loopback opt-in and credentials',()=>{
  const help=run(['--help']);
  assert.equal(help.status,0);
  assert.match(help.stdout,/--isolated-synthetic.*--backup-restore.*--postgres-source/);
  for(const args of [[],['--backup-restore'],['--isolated-synthetic','postgresql://external'],['--isolated-synthetic','--backup-restore','extra'],
    ['--isolated-synthetic','--postgres-source','--postgres-source']]){
    const result=run(args);
    assert.equal(result.status,2);
    assert.match(result.stderr,/用法/);
  }
  for(const env of [{},{RUNDO_PG_PROOF_PASSWORD:'too-short',RUNDO_PG_PROOF_PORT:'1234'},
    {RUNDO_PG_PROOF_PASSWORD:'a'.repeat(32),RUNDO_PG_PROOF_PORT:'0'}]){
    const result=run(['--isolated-synthetic'],env);
    assert.equal(result.status,2);
    assert.match(result.stderr,/一次性合成密码/);
  }
});
