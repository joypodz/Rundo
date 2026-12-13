import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readdir,rm,realpath,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {startup} from './helpers/client.mjs';
import {connection} from '../src/connection.mjs';
import {OpenAIUiToolMetadataSchema,OpenAIUiResourceMetadataSchema} from '@openai/mcp-extensions';
const view='1'.repeat(32);

test('entrypoints are empty-input, offline, app-only and network-free',async t=>{
  const home=await mkdtemp(join(await realpath(tmpdir()),'rd-app-'));
  t.after(()=>rm(home,{recursive:true,force:true}));
  const {client,call,close}=await startup(home);
  t.after(close);
  const {tools}=await client.listTools();
  const settings=client.getServerCapabilities().experimental['openai/settings'];
  assert.equal(settings.readTool,'rundo.settings_read');
  assert.equal(settings.updateTool,'rundo.settings_update');
  assert.equal(tools.length,8);
  for(const tool of tools)assert.deepEqual(tool._meta.ui.visibility,['app']);
  for(const [name,type] of [['home','global'],['activity','thread']]){
    const tool=tools.find(t=>t.name==='rundo.'+name);
    assert.deepEqual(tool.icons.map(i=>i.theme),['light','dark']);
    const entry=OpenAIUiToolMetadataSchema.parse(tool._meta['openai/ui']);
    assert.equal(entry.entrypoints[0].type,type);
    const r=await call(name);
    assert.equal(r.surface,name);
    assert.deepEqual(r.preferences,{refresh:true,starters:true});
    assert.equal(r.items,undefined);
    const {contents:[doc]}=await client.readResource({uri:tool._meta.ui.resourceUri});
    assert.equal(doc.mimeType,'text/html;profile=mcp-app');
    OpenAIUiResourceMetadataSchema.parse(doc._meta['openai/ui']);
    assert.deepEqual(doc._meta.ui.csp,{connectDomains:[],resourceDomains:[]});
    assert.ok(doc.text.includes('data-surface="'+name+'"'));
    assert.doesNotMatch(doc.text,/<(script|img|link)\s[^>]*(src|href)\s*=/i);
  }
  for(const name of ['status','open','disconnect'])assert.deepEqual(await call(name,{view}),{ok:false});
  assert.deepEqual(await call('pair',{view,code:'123456781234'}),{ok:false});
  assert.deepEqual(await readdir(home),[]);
  assert.deepEqual((await call('settings_read')).values,{refresh:true,starters:true});
  assert.deepEqual((await call('settings_update',{set:{starters:false}})).values,{refresh:true,starters:false});
  assert.deepEqual((await call('home')).preferences,{refresh:true,starters:false});
  await assert.rejects(call('settings_update',{set:{root:'/tmp'}}));
  await assert.rejects(call('open',{view,draft:'猫'.repeat(4001)}));
  await assert.rejects(call('open',{view,target:'feedface'}));
  await assert.rejects(call('open',{view,target:'a'.repeat(32),approve:true}));
  await assert.rejects(call('home',{view}));
  const dir=join(home,'.rundo-desktop');
  assert.deepEqual(await readdir(dir),['view-preferences-v1.json']);
  assert.equal((await lstat(dir)).mode&0o077,0);
});
test('client cannot specify paths, URLs or operations before pairing',async()=>{
  const link=connection();
  assert.deepEqual(await link.pair({view,code:'../bad'}),{ok:false});
  assert.deepEqual(await link.act(view,'execute'),{ok:false});
  link.close();
});
