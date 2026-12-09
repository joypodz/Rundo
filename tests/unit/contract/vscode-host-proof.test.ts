import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

test('independent editor proof requires opt-in and never starts a candidate without a display',()=>{
  const script=fileURLToPath(new URL('../../../scripts/vscode-host-proof.ts',import.meta.url));
  const run=(args:string[])=>execFileSync(process.execPath,[script,...args],{
    encoding:'utf8',env:{PATH:'/usr/bin:/bin'},stdio:['ignore','pipe','pipe'],
  });
  assert.match(run(['--help']),/--isolated-runner/);
  assert.throws(()=>run(['--editor-executable','/tmp/not-used']));
  if(process.platform==='linux')assert.throws(()=>run(['--editor-executable','/tmp/not-used','--isolated-runner']),/needs its own display/);
});

test('editor preflight rejects an indirect candidate and reports fixed categories without launching or printing paths',async t=>{
  if(process.platform!=='linux'){t.skip('Linux runner contract');return;}
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-editor-preflight-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const editor=join(root,'synthetic-executable'),indirect=join(root,'indirect');
  const marker=join(root,'would-be-launched');
  await writeFile(editor,'#!/bin/sh\nprintf started > "$HOME/would-be-launched"\n',{mode:0o700});
  await symlink(editor,indirect);
  const script=fileURLToPath(new URL('../../../scripts/vscode-host-proof.ts',import.meta.url));
  const run=(candidate:string)=>spawnSync(process.execPath,[script,'--preflight','--isolated-runner','--editor-executable',candidate],{
    encoding:'utf8',env:{PATH:'/usr/bin:/bin',TMPDIR:root,HOME:root},timeout:3000,
  });
  const direct=run(editor),linked=run(indirect);
  for(const [check,executable] of [[direct,'canonical-file'],[linked,'unavailable']] as const){
    assert.equal(check.status,2);
    assert.equal(check.stderr,'');
    assert.ok(!check.stdout.includes(root));
    const report=JSON.parse(check.stdout);
    assert.equal(report.executable,executable);
    assert.equal(report.displayMarker,'missing');
    assert.match(report.ipc,/^private-unix-(available|blocked)$/);
    assert.equal(report.readyForOperatorCheck,false);
    assert.equal(report.isolatedDisplayVerified,false);
    assert.equal(report.editorProvenanceVerified,false);
    assert.equal(report.liveEditorValidation,false);
  }
  await assert.rejects(readFile(marker),{code:'ENOENT'});
  const {readdir}=await import('node:fs/promises');
  assert.deepEqual((await readdir(root)).sort(),['indirect','synthetic-executable']);
});

test('editor host test entry verifies actual loopback tree and SSE and only writes scoped evidence',async t=>{
  if(process.platform==='win32'){t.skip('Unix local-token permissions');return;}
  const {realpath}=await import('node:fs/promises');
  const dir=await realpath(await mkdtemp(join(tmpdir(),'rundo-editor-suite-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const token=randomBytes(32).toString('hex'),taskId=randomUUID();
  const tokenDir=join(dir,'tokens'),tokenFile=join(tokenDir,'local.token'),proofFile=join(dir,'evidence.json');
  await mkdir(tokenDir,{mode:0o700});
  await writeFile(tokenFile,token+'\n',{mode:0o600});
  const requests:string[]=[];
  const rows=[{seq:1,kind:'snapshot',state:'queued'},{seq:2,kind:'state',state:'cancelled'}];
  const fixture=createServer((req,res)=>{
    assert.equal(req.headers.authorization,'Bearer '+token);
    assert.ok(req.url?.startsWith('/v1/tasks/'+taskId+'/'));
    requests.push(req.url!);
    if(req.url!.endsWith('/tree'))res.end(JSON.stringify({nodes:[{id:taskId,parentId:null,depth:0,state:'cancelled',approvalState:'withdrawn'}]}));
    else if(req.url!.endsWith('/trace'))res.end(JSON.stringify({events:rows}));
    else{
      res.setHeader('Content-Type','text/event-stream');
      res.end(rows.map(row=>'id: '+row.seq+'\nevent: task\ndata: '+JSON.stringify(row)+'\n\n').join('')+
        'event: terminal\ndata: {"state":"cancelled"}\n\n');
    }
  });
  fixture.listen(0,'127.0.0.1');await once(fixture,'listening');
  t.after(()=>new Promise<void>(resolve=>fixture.close(()=>resolve())));
  const port=(fixture.address() as {port:number}).port,config=join(dir,'config.json');
  await writeFile(config,JSON.stringify({v:1,port,taskId,tokenFile,proofFile}),{mode:0o600});
  const entry=new URL('../../helpers/vscode-preview/host-test/index.cjs',import.meta.url),cwdRequire=createRequire(entry);
  const manifest=cwdRequire('../package.json'),ids:string[]=[];
  const extension={isActive:false,async activate(){this.isActive=true;}};
  const facade={
    version:'1.99.5',extensions:{getExtension:(id:string)=>{assert.equal(id,'rundo-dev.rundo-local-preview');return extension;}},
    commands:{getCommands:async()=>manifest.contributes.commands.map((x:{command:string})=>x.command),
      executeCommand:async(id:string)=>ids.push(id)},
  };
  const exports:{run?:()=>Promise<void>}={};
  vm.runInNewContext(await readFile(entry,'utf8'),{
    exports,AbortSignal,process:{env:{RUNDO_EDITOR_FIXTURE:config}},
    require:(module:string)=>module==='vscode'?facade:cwdRequire(module),
  });
  assert.ok(exports.run);await exports.run();
  assert.deepEqual(ids,['rundo.preview.forget']);
  assert.equal(requests.length,3);
  const evidence=await readFile(proofFile,'utf8');
  assert.ok(!evidence.includes(token)&&!evidence.includes(dir));
  assert.deepEqual(JSON.parse(evidence),{v:1,editorVersion:'1.99.5',activated:true,commands:true,
    loopbackTree:true,loopbackFollow:true,forgetCommandInvoked:true,secretStorageImportVerified:false,visualUiVerified:false});
});

test('runner contract uses a fresh actual Mock backend, with an explicitly synthetic editor process',async t=>{
  if(process.platform!=='linux'||!process.getuid?.()){t.skip('Non-root Linux runner contract');return;}
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-fake-editor-runner-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const binary=join(root,'synthetic-editor.cjs');
  await writeFile(binary,`#!${process.execPath}
const assert=require('node:assert/strict'),fs=require('node:fs');
(async()=>{
  const args=process.argv.slice(2);
  for(const key of ['--extensionDevelopmentPath=','--extensionTestsPath=','--user-data-dir=','--extensions-dir=']){
    const arg=args.find(x=>x.startsWith(key));assert.ok(arg);assert.ok(fs.existsSync(arg.slice(key.length)));
  }
  assert.ok(args.includes('--new-window')&&!args.includes('--no-sandbox')&&!args.includes('--disable-workspace-trust'));
  const cfg=JSON.parse(fs.readFileSync(process.env.RUNDO_EDITOR_FIXTURE,'utf8'));
  const origin='http://127.0.0.1:'+cfg.port;
  const token=fs.readFileSync(cfg.tokenFile,'utf8').trim();
  const health=await (await fetch(origin+'/health')).json();
  assert.equal(health.mode,'mock');
  const headers={authorization:'Bearer '+token};
  const tree=await (await fetch(origin+'/v1/tasks/'+cfg.taskId+'/tree',{headers})).json();
  assert.equal(tree.nodes[0].state,'cancelled');
  fs.writeFileSync(cfg.proofFile,JSON.stringify({v:1,editorVersion:'1.99.5',activated:true,commands:true,
    loopbackTree:true,loopbackFollow:true,forgetCommandInvoked:true,secretStorageImportVerified:false,visualUiVerified:false}),{mode:0o600});
})().catch(()=>{process.exitCode=1});
`,{mode:0o700});
  const script=fileURLToPath(new URL('../../../scripts/vscode-host-proof.ts',import.meta.url));
  const result=JSON.parse(execFileSync(process.execPath,[script,'--editor-executable',binary,'--isolated-runner'],{
    encoding:'utf8',env:{PATH:'/usr/bin:/bin',DISPLAY:':fixture-only',TMPDIR:root,HOME:root},timeout:15_000,
  }));
  // This deliberately substitutes a synthetic process. The real host remains unverified.
  assert.equal(result.loopbackTree,true);
  assert.equal(result.visualUiVerified,false);
  const {readdir}=await import('node:fs/promises');
  assert.deepEqual(await readdir(root),['synthetic-editor.cjs']);
});
