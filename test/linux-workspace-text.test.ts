import assert from 'node:assert/strict';
import {link,mkdir,mkdtemp,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {readBoundedWorkspaceText} from '../tests/helpers/cli/legacy-preview/commands/linux-workspace-text.ts';
import {workspaceCommand} from '../tests/helpers/cli/legacy-preview/commands/workspace.ts';

test('bounded Linux read requires an active workspace grant and never follows links or reads bookkeeping data',{
  skip:process.platform!=='linux'||!['x64','arm64'].includes(process.arch),
},async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'rundo-safe-text-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,'root'),storage=join(root,'generated'),sibling=join(dir,'outside');
  await mkdir(root);await mkdir(sibling);await mkdir(join(root,'src'));
  await writeFile(join(root,'src','hello.txt'),'仅测试文本');
  await writeFile(join(root,'src','binary'),Buffer.from([0,1,2]));
  await writeFile(join(root,'src','large'),Buffer.alloc(17*1024,65));
  await writeFile(join(root,'.env'),'test environment fixture');
  await writeFile(join(sibling,'fixture'),'outside fixture');
  await symlink(sibling,join(root,'foreign'));
  await link(join(sibling,'fixture'),join(root,'hardlink'));
  const env={RUNDO_DATA_DIR:storage};
  const run=(...args:string[])=>workspaceCommand(args,root,env);
  await assert.rejects(run('read-text','project','src/hello.txt'));
  const grant=await run('add','project','.');
  const result=await run('read-text','project','src/hello.txt');
  assert.deepEqual(result,{...grant,text:'仅测试文本',bytes:15,readOnly:true});
  assert.doesNotMatch(JSON.stringify(result),/scratch|\/tmp/);
  await writeFile(join(storage,'hiddenFixture'),'generated work');
  for(const target of ['../outside/fixture','foreign/fixture','hardlink','.env','src/binary','src/large','generated/hiddenFixture'])
    await assert.rejects(run('read-text','project',target),/不能安全读取/);
  let checks=0;
  await assert.rejects(readBoundedWorkspaceText(root,'src/hello.txt',async()=>{
    if(++checks===3)throw Error('scope was revoked before the read result left the broker');
  }),/不能安全读取/);
  let renameAt=0;
  await assert.rejects(readBoundedWorkspaceText(root,'src/hello.txt',async()=>{
    if(++renameAt===2){
      await rename(join(root,'src','hello.txt'),join(root,'src','old'));
      await writeFile(join(root,'src','hello.txt'),'different fixture');
    }
  }),/不能安全读取/);
  await run('revoke','project');
  await assert.rejects(run('read-text','project','src/hello.txt'),/已撤销/);
});
