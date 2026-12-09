import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const script=fileURLToPath(new URL('../../../scripts/codex-sealed-handshake-proof.ts',import.meta.url));
function run(...args:string[]){
  return spawnSync(process.execPath,[script,...args],{env:{PATH:'/usr/bin:/bin'},encoding:'utf8',timeout:5000});
}
test('sealed Codex proof is explicit and rejects arbitrary arguments before attempting a process',()=>{
  const help=run('--help');
  assert.equal(help.status,0);assert.match(help.stdout,/--isolated-runner/);
  for(const args of [[],['--archive','/tmp/untrusted'],['--isolated-runner','--archive','relative'],
    ['--isolated-runner','--preflight','--models']]){
    const refused=run(...args);
    assert.equal(refused.status,1);assert.equal(refused.stdout,'');
    assert.match(refused.stderr,/用法/);
    assert.doesNotMatch(refused.stderr,/home|untrusted|relative|modelCalled/);
  }
});
