import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {MockTemplateCache} from '../tests/helpers/server/legacy-preview/cloud-runner/mock-template-cache.ts';

test('same approved Mock template is reused after restart; image and owner changes do not collide',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'rundo-template-')),file=join(dir,'ledger.sqlite');
  const first=new DatabaseSync(file),second=new DatabaseSync(file);
  t.after(async()=>{second.close();first.close();await rm(dir,{recursive:true,force:true});});
  const owner={tenant:'fixture',actor:'owner'},other={...owner,actor:'other'};
  const config={templateId:'locked',agentId:'preview-mock',imageDigest:'f'.repeat(64),
    mode:'readonly',network:'none',credentials:'none'};
  const cache=new MockTemplateCache(first);
  const entry=cache.resolve(owner,config);
  assert.equal(entry.reused,false);assert.equal(entry.mockOnly,true);
  assert.match(entry.resolvedId,/^fixture_template_[a-z0-9]{32}$/);
  const recovered=new MockTemplateCache(second);
  assert.deepEqual(recovered.resolve(owner,config),{...entry,reused:true});
  assert.notEqual(recovered.resolve(other,config).resolvedId,entry.resolvedId);
  assert.notEqual(recovered.resolve(owner,{...config,imageDigest:'e'.repeat(64)}).resolvedId,entry.resolvedId);
  assert.throws(()=>recovered.resolve(owner,{...config,network:'enabled'}));
  assert.throws(()=>recovered.resolve(owner,{...config,order:'install'}));
  assert.equal(first.prepare('SELECT count(*) AS n FROM mock_template_cache').get()?.n,3);
});
