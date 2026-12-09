import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {evaluateStaging,parseStagingArgs} from '../../../scripts/staging-contract.ts';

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
  const script=fileURLToPath(new URL('../../../scripts/staging-readiness.ts',import.meta.url));
  const help=execFileSync(process.execPath,[script,'--help'],{encoding:'utf8'});
  assert.match(help,/--require linux-isolation/);
  assert.doesNotMatch(help,/liveProviderCalls/);
  assert.throws(()=>execFileSync(process.execPath,[script,'--require','unsafe'],{encoding:'utf8',stdio:['ignore','pipe','pipe']}),
    error=>Boolean(error&&typeof error==='object'&&'status' in error&&error.status===1&&'stdout' in error&&error.stdout===''));
});

test('runner can specify a local editor candidate without starting it or exposing its path',async t=>{
  const {mkdtemp,rm,writeFile,stat,symlink}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join,isAbsolute}=await import('node:path');
  const root=await mkdtemp(join(tmpdir(),'rundo-editor-candidate-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const candidate=join(root,'editor test fixture'),marker=join(root,'must-not-run');
  assert.equal(isAbsolute(candidate),true);
  await writeFile(candidate,'#!/bin/sh\nprintf ran > "$RUNDO_TEST_MARKER"\n',{mode:0o700});
  assert.throws(()=>parseStagingArgs(['--editor-executable','relative/code']),/Usage/);
  assert.throws(()=>parseStagingArgs(['--editor-executable',candidate,'--editor-executable',candidate]),/Usage/);
  const parsed=parseStagingArgs(['--editor-executable',candidate]);
  if(parsed.help)throw Error('unexpected help');
  assert.equal(parsed.editorExecutable,candidate);
  const script=fileURLToPath(new URL('../../../scripts/staging-readiness.ts',import.meta.url));
  const run=(path:string)=>execFileSync(process.execPath,[script,'--editor-executable',path],{
    encoding:'utf8',env:{PATH:'/usr/bin:/bin',HOME:root,TMPDIR:root,RUNDO_TEST_MARKER:marker},
  });
  const output=run(candidate);
  assert.equal(output.includes(candidate),false);
  assert.deepEqual(JSON.parse(output).editor,{desktopDetected:true,displayDetected:false,probeSource:'explicit-candidate'});
  await assert.rejects(stat(marker));
  if(process.platform!=='win32'){
    const alias=join(root,'alias');
    await symlink(candidate,alias);
    assert.equal(JSON.parse(run(alias)).editor.desktopDetected,false);
  }
});

test('private editor IPC is a separate Linux prerequisite, not proof of a live editor',()=>{
  const selected=parseStagingArgs(['--require','editor-display-ipc']);
  const base={linuxIsolation:'no-op-passed' as const,editor:{desktopDetected:true,displayDetected:true},agentCommands:[]};
  assert.deepEqual(evaluateStaging(base,selected.required).missingRequired,['editor-display-ipc']);
  assert.deepEqual(evaluateStaging({...base,editor:{...base.editor,ipc:'private-unix-blocked'}},selected.required).missingRequired,['editor-display-ipc']);
  const ready=evaluateStaging({...base,editor:{...base.editor,ipc:'private-unix-available'}},selected.required);
  assert.equal(ready.requiredPrerequisitesMet,true);
  const script=fileURLToPath(new URL('../../../scripts/staging-readiness.ts',import.meta.url));
  const execution=()=>execFileSync(process.execPath,[script,'--require','editor-display-ipc'],{
    encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:8000,
  });
  let output:string;
  try{output=execution();}
  catch(error){
    if(!error||typeof error!=='object'||!('status' in error)||error.status!==2||!('stdout' in error))throw error;
    output=String(error.stdout);
  }
  const report=JSON.parse(output);
  assert.equal(report.liveEditorValidation,false);
  assert.equal(report.liveProviderCalls,false);
  assert.ok(['private-unix-blocked','private-unix-available','not-linux'].includes(report.editor.ipc));
  assert.doesNotMatch(output,/probe\.sock|rundo-display-/);
});
