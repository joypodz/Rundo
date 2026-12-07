import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {evaluateStaging,parseStagingArgs} from '../scripts/staging-contract.ts';

test('staging requirements reject unknown flags and dedupe supported prerequisites',()=>{
  assert.deepEqual(parseStagingArgs(['--require','linux-isolation','--require','editor-host','--require','linux-isolation']),
    {help:false,required:['linux-isolation','editor-host']});
  assert.throws(()=>parseStagingArgs(['--require','provider-live']),/Usage/);
  assert.throws(()=>parseStagingArgs(['--require']),/Usage/);
});

test('staging contract does not turn a visible CLI into authorized real execution',()=>{
  const empty={linuxIsolation:'blocked' as const,editor:{desktopDetected:false,displayDetected:false},agentCommands:[]};
  assert.deepEqual(evaluateStaging(empty,['linux-isolation','agent-command']).missingRequired,['linux-isolation','agent-command']);
  assert.equal(evaluateStaging(empty,[]).requiredPrerequisitesMet,true);
  const withEditor={linuxIsolation:'no-op-passed' as const,editor:{desktopDetected:true,displayDetected:false},
    agentCommands:[{found:true}]};
  const result=evaluateStaging(withEditor,['editor-host','agent-command']);
  assert.equal(result.requiredPrerequisitesMet,false);
  assert.equal(result.checks['editor-host'].observation,'display-not-detected');
  assert.equal(result.checks['agent-command'].observation,'command-detected');
  assert.deepEqual(result.missingRequired,['editor-host']);
});

test('help and invalid argument paths stop without running environment probes',()=>{
  const script=fileURLToPath(new URL('../scripts/staging-readiness.ts',import.meta.url));
  const help=execFileSync(process.execPath,[script,'--help'],{encoding:'utf8'});
  assert.match(help,/--require linux-isolation/);
  assert.doesNotMatch(help,/liveProviderCalls/);
  assert.throws(()=>execFileSync(process.execPath,[script,'--require','unsafe'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}),
    error=>Boolean(error&&typeof error==='object'&&'status' in error&&error.status===1&&'stdout' in error&&error.stdout===''));
});
