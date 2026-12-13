import {it,expect} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {directoryLab,localOwner} from '../helpers/runtime-proof/directory.ts';
import {sqliteWebExtensions} from '../../packages/db/src/runtime/web-extensions.ts';
import {webExtensionV1} from '../../packages/protocol/src/web-extension.ts';

const manifest=webExtensionV1.parse({schemaVersion:1,version:'1.0.0',id:'tests.review',title:'审查助手',actions:[
  {id:'review',label:'整理',type:'draft',text:'text-only <script>partial</script>',preference:{label:'格式',choices:[
    {label:'摘要',suffix:'short'},{label:'分组',suffix:'by-topic'}]}},
  {id:'open',label:'查看待办',type:'activity',lane:'attention'}]});
const scope={workspace:'lab',configurationRevision:'a'.repeat(64)};
const action=manifest.actions[0];
it('installs the documented example and applies its selected preference to a draft only',async()=>{
  const file=new URL('../../examples/web-extensions/weekly-review.json',import.meta.url);
  const example=webExtensionV1.parse(JSON.parse(await readFile(file,'utf8')));
  const db=new DatabaseSync(':memory:'),store=sqliteWebExtensions(db,scope);
  try{
    const {revision}=store.list(localOwner,'menu');
    const {revision:installed}=store.apply(localOwner,{op:'install',manifest:example,revision});
    const {revision:configured}=store.apply(localOwner,{op:'choose',id:example.id,action:'prepare',index:1,revision:installed});
    const invoke=(action:string)=>store.apply(localOwner,{op:'invoke',id:example.id,action,revision:configured});
    expect(invoke('prepare')).toMatchObject({result:{type:'draft',text:expect.stringContaining('按项目分组')}});
    expect(invoke('pending')).toMatchObject({result:{type:'activity',lane:'attention'}});
    const input=(action:string)=>store.apply(localOwner,{op:'invoke',id:example.id,action,placement:'task.input',revision:configured});
    expect(store.list(localOwner,'inputs')).toMatchObject({
      items:[{id:example.id,actions:[{id:'prepare',type:'draft'}]}]});
    expect(input('prepare')).toMatchObject({result:{type:'draft',placement:'task.input',text:expect.stringContaining('按项目分组')}});
    expect(()=>input('pending')).toThrow();
    store.apply(localOwner,{op:'enabled',id:example.id,enabled:false,revision:configured});
    expect(store.list(localOwner,'inputs').items).toEqual([]);
    expect(()=>input('prepare')).toThrow();
  }finally{db.close();}
});
it('scopes inert preferences to owner, tenant, workspace and physical registration with durable revocation',()=>{
  const db=new DatabaseSync(':memory:'),store=sqliteWebExtensions(db,scope),who=localOwner;
  try{
    const {revision:empty}=store.list(who,'menu');
    const {revision:first}=store.apply(who,{op:'install',manifest,revision:empty});
    expect(store.inspect(who,manifest.id)).toMatchObject({choices:[0,0],enabled:true,revision:first});
    const {revision:next}=store.apply(who,{op:'choose',id:manifest.id,action:action.id,index:1,revision:first});
    const invoke=(revision:string)=>store.apply(who,{op:'invoke',id:manifest.id,action:action.id,revision});
    expect(store.list(who,'inputs').items).toEqual([]);
    expect(()=>store.apply(who,{op:'invoke',id:manifest.id,action:action.id,placement:'task.input',revision:next})).toThrow();
    expect(()=>invoke(first)).toThrow();
    expect(invoke(next)).toEqual({revision:next,result:{type:'draft',text:'text-only <script>partial</script>\nby-topic'}});
    expect(store.apply(who,{op:'invoke',id:manifest.id,action:'open',revision:next})).toEqual({revision:next,result:{type:'activity',lane:'attention'}});
    expect(()=>store.apply(who,{op:'choose',id:manifest.id,action:'open',index:1,revision:next})).toThrow();
    for(const [other,actor] of [
      [store,{...who,actor:'different'}],[store,{...who,tenant:'different'}],
      [sqliteWebExtensions(db,{...scope,workspace:'other'}),who],
      [sqliteWebExtensions(db,{...scope,configurationRevision:'f'.repeat(64)}),who]
    ] as const){
      expect(other.list(actor,'manage').items).toEqual([]);
      expect(()=>other.inspect(actor,manifest.id)).toThrow();
      expect(()=>other.apply(actor,{op:'remove',id:manifest.id,revision:next})).toThrow();
    }
    const disabled=store.apply(who,{op:'enabled',id:manifest.id,enabled:false,revision:next});
    expect(()=>invoke(next)).toThrow();expect(()=>invoke(disabled.revision)).toThrow();
    expect(store.list(who,'actions').items).toEqual([]);
    const deleted=store.apply(who,{op:'remove',id:manifest.id,revision:disabled.revision});
    const installed=store.apply(who,{op:'install',manifest,revision:deleted.revision});
    expect(()=>invoke(first)).toThrow();expect(loaded()).toEqual([0,0]);
    function loaded(){return sqliteWebExtensions(db,scope).inspect(who,manifest.id).choices;}
    expect(installed.revision).not.toBe(first);
  }finally{db.close();}
});
it('checks closed manifests and the same-origin owner boundary without invoking an Agent or creating tasks',async()=>{
  const lab=await directoryLab(),s=await lab.start();
  try{
    const path='/extensions',menu=await s.get(path);
    const install=(m:unknown)=>({op:'install',manifest:m,revision:menu.revision});
    expect((await s.call(path,undefined,{authorization:''})).status).toBe(401);
    expect((await s.call(path,undefined,{'sec-fetch-site':'cross-site'})).status).toBe(403);
    expect((await s.call(path,install(manifest),{origin:''})).status).toBe(403);
    expect((await s.call(path,install(manifest),{origin:'https://unknown.invalid'})).status).toBe(403);
    const problem=await s.call(path,install({...manifest,actions:[{...action,
      privateFieldName:'synthetic secret',text:'private draft'}]}));
    expect(problem.status).toBe(400);
    expect(await problem.json()).toEqual({code:'INVALID_WEB_MANIFEST',field:'manifest.actions[0]',reason:'只保留此位置支持的字段。'});
    const size=await s.call(path,install({...manifest,actions:[{...action,alsoIn:'task.input',text:'文'.repeat(998)}]}));
    expect(await size.json()).toEqual({code:'INVALID_WEB_MANIFEST',field:'manifest.actions[0].alsoIn',
      reason:'补充说明与每一种后缀组合都不能超过 3,000 字节。'});
    for(const m of [{...manifest,id:'rundo.approve'},{...manifest,script:'noop'},{...manifest,title:'\u202e\u202a'},
      {...manifest,settings:{token:'forbidden'}},{...manifest,actions:[action,action]},
      {...manifest,actions:[{...action,type:'approve'}]},{...manifest,actions:[{...action,readDraft:true}]},
      {...manifest,actions:[{...action,alsoIn:'task.approval'}]},{...manifest,actions:[{...action,alsoIn:'task.input',mode:'steer'}]},
      {...manifest,actions:[{...action,alsoIn:'task.input',text:'文'.repeat(998)}]},
      {...manifest,actions:[{...action,href:'https://synthetic.invalid'}]},{...manifest,actions:[{...action,text:'文'.repeat(3000)}]}])
      expect((await s.call(path,install(m))).status).toBe(400);
    expect((await s.call(path,install(manifest))).status).toBe(200);
    expect((await s.call(path,install(manifest))).status).toBe(409);
    const summary=await s.get(path);
    expect(summary.items).toHaveLength(2);
    expect(JSON.stringify(summary)).not.toMatch(/script|partial|short|by-topic/);
    const cmd={op:'invoke',id:manifest.id,action:'review',revision:summary.revision};
    expect((await s.call(path,{...cmd,prompt:'input'})).status).toBe(400);
    expect((await s.call(path,{...cmd,placement:'task.input',taskId:'foreign'})).status).toBe(400);
    expect((await s.call(path,{...cmd,placement:'task.input'})).status).toBe(409);
    expect((await s.call(path,cmd)).status).toBe(200);
    expect((await s.get('')).items).toEqual([]);
    expect([await lab.primary(),await lab.other()]).toEqual([[],[]]);
  }finally{await s.close();await lab.close();}
});
it('pages 128 packages deterministically and refuses the 129th without affecting the revision',()=>{
  const db=new DatabaseSync(':memory:'),store=sqliteWebExtensions(db,scope),who=localOwner;
  try{
    let revision=store.list(who,'menu').revision;
    const ids:string[]=[];
    for(let i=0;i<128;i++){
      const id='ext.example-'+i;ids.push(id);
      revision=store.apply(who,{op:'install',manifest:{...manifest,id},revision}).revision;
    }
    const menu=store.list(who,'menu');
    expect(menu.items.length).toBe(3);expect(Buffer.byteLength(JSON.stringify(menu))).toBeLessThan(2048);
    const all:string[]=[];
    let after:string|undefined;
    do{
      const result=store.list(who,'manage',after);expect(result.revision).toBe(revision);
      all.push(...result.items.map(item=>item.id));after='after' in result?result.after:undefined;
    }while(after);
    expect(all).toEqual(ids.sort());
    expect(()=>store.apply(who,{op:'install',manifest,revision})).toThrow();
    expect(store.list(who,'menu').revision).toBe(revision);
  }finally{db.close();}
});

it('publishes only explicitly pinned pages, keeps local checks private, and retires their state on removal',()=>{
  const db=new DatabaseSync(':memory:'),store=sqliteWebExtensions(db,scope),who=localOwner;
  const ext={...manifest,page:{description:'开始前逐个核对',checklist:['甲','乙','丙']}};
  const menu=()=>store.list(who,'menu');
  const pin=(id:string,pinned=true)=>store.apply(who,{op:'pin',id,pinned,revision:menu().revision});
  try{
    const ids=['tests.a','tests.b','tests.c','tests.d','tests.e','tests.f','tests.g'];
    for(const id of ids)store.apply(who,{op:'install',manifest:{...ext,id},revision:menu().revision});
    expect(menu()).not.toHaveProperty('pages');
    for(const id of ids.slice(-3))pin(id);
    expect(menu()).toMatchObject({pages:ids.slice(-3).map(id=>({id,title:ext.title}))});
    expect(Buffer.byteLength(JSON.stringify(menu()))).toBeLessThan(2048);
    const revision=menu().revision,id='tests.g';
    expect(()=>pin('tests.b')).toThrow();
    expect(()=>store.apply(who,{op:'check',id,revision,checked:[true]})).toThrow();
    expect(menu().revision).toBe(revision);
    store.apply(who,{op:'check',id,revision,checked:[true,false,true]});
    expect(()=>store.apply(who,{op:'check',id,revision,checked:[false,false,false]})).toThrow();
    const page=()=>sqliteWebExtensions(db,scope).inspect(who,id).page;
    expect(page()).toEqual({pinned:true,checked:[true,false,true]});
    expect(JSON.stringify(menu())).not.toMatch(/checked|开始前|text-only/);
    expect(store.list({...who,tenant:'other'},'menu')).not.toHaveProperty('pages');
    expect(()=>store.inspect({...who,actor:'other'},id)).toThrow();
    store.apply(who,{op:'enabled',id,enabled:false,revision:menu().revision});
    expect(page()).toEqual({pinned:false,checked:[true,false,true]});
    expect(()=>pin(id)).toThrow();
    expect(()=>store.apply(who,{op:'check',id,checked:[false,false,false],revision:menu().revision})).toThrow();
    store.apply(who,{op:'enabled',id,enabled:true,revision:menu().revision});
    expect(page()?.pinned).toBe(false);
    pin(id);pin(id,false);pin(id);
    store.apply(who,{op:'remove',id,revision:menu().revision});
    store.apply(who,{op:'install',manifest:{...ext,id},revision:menu().revision});
    expect(page()).toEqual({pinned:false,checked:[false,false,false]});
    expect(db.prepare('SELECT count(*) AS n FROM runtime_web_page_state WHERE id=?').get(id)).toEqual({n:0});
  }finally{db.close();}
});

it('does not let an author pin a page, pre-check a box, redefine its controls, or override navigation',()=>{
  for(const page of [
    {description:'test',pinned:true},{description:'test',url:'https://example.invalid'},
    {description:'test',checklist:[{text:'X',checked:true}]},{description:'test',checklist:['x','x']},
    {description:'test',checklist:Array.from({length:9},(_,i)=>String(i))},
    {description:'test',checklist:['\u202etext']},{description:'<script>'},{description:'test',action:'approve'},
  ])expect(webExtensionV1.safeParse({...manifest,page}).success).toBe(false);
  const db=new DatabaseSync(':memory:'),store=sqliteWebExtensions(db,scope);
  try{
    const revision=store.list(localOwner,'menu').revision;
    const current=store.apply(localOwner,{op:'install',manifest,revision}).revision;
    expect(()=>store.apply(localOwner,{op:'pin',id:manifest.id,revision:current,pinned:true})).toThrow();
  }finally{db.close();}
});
