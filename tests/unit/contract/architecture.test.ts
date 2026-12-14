import assert from 'node:assert/strict';
import {readdir,readFile} from 'node:fs/promises';
import {dirname,isAbsolute,relative,resolve,sep} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

type Workspace={
  name:string; group:'apps'|'packages'; dir:string;
  private?:boolean; exports?:Record<string,string>; dependencies?:Record<string,string>; devDependencies?:Record<string,string>;
};
const root=fileURLToPath(new URL('../../../',import.meta.url));
const within=(base:string,target:string)=>{
  const path=relative(base,target);
  return path!== '..' && !path.startsWith('..'+sep) && !isAbsolute(path);
};

function imports(file:string,body:string){
  const source=ts.createSourceFile(file,body,ts.ScriptTarget.Latest,true);
  const result:string[]=[];
  const add=(node:ts.Node|undefined)=>{
    if(node && ts.isStringLiteralLike(node))result.push(node.text);
  };
  const visit=(node:ts.Node)=>{
    if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node))add(node.moduleSpecifier);
    else if(ts.isImportEqualsDeclaration(node)&&ts.isExternalModuleReference(node.moduleReference))add(node.moduleReference.expression);
    else if(ts.isImportTypeNode(node)&&ts.isLiteralTypeNode(node.argument))add(node.argument.literal);
    else if(ts.isCallExpression(node)&&(node.expression.kind===ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression)&&node.expression.text==='require')))add(node.arguments[0]);
    ts.forEachChild(node,visit);
  };
  visit(source);
  return result;
}

function violation(workspace:Workspace,file:string,name:string,all:Map<string,Workspace>){
  if(name.startsWith('.')||isAbsolute(name)){
    return within(workspace.dir,resolve(dirname(file),name))?undefined:'use another workspace’s named public API, not a relative path';
  }
  if(workspace.name==='@rundo/core')return 'pure scheduling core must not import platform or adapter modules';
  if(name.startsWith('node:'))return undefined;
  // VS Code provides this API at runtime, not pnpm. No other workspace gets this exception.
  if(workspace.name==='rundo-local-preview'&&name==='vscode')return undefined;
  const segments=name.split('/');
  const packageName=segments.splice(0,name.startsWith('@')?2:1).join('/');
  const dep=all.get(packageName);
  // The HTTP server hosts the public browser assets, not any Web app entry point or internals.
  const hostedWebAssets=workspace.name==='@rundo/server'&&name==='@rundo/web/runtime-assets';
  if(dep?.group==='apps' && dep!==workspace&&!hostedWebAssets)return 'an app is an entry point, not a shared library';
  if(dep && !Object.hasOwn(dep.exports??{},segments.length?'./'+segments.join('/') : '.'))return 'workspace subpath is not public';
  if(dep!==workspace && !Object.hasOwn(workspace.dependencies??{},packageName))return 'declare the runtime dependency in the consuming workspace manifest';
}

async function workspaces(){
  const all=new Map<string,Workspace>();
  for(const group of ['apps','packages'] as const){
    for(const entry of await readdir(resolve(root,group),{withFileTypes:true})){
      if(!entry.isDirectory())continue;
      const dir=resolve(root,group,entry.name);
      const config=JSON.parse(await readFile(resolve(dir,'package.json'),'utf8')) as Omit<Workspace,'group'|'dir'>;
      if(group==='apps'&&entry.name==='vscode-extension'){
        // Keep the existing VS Code extension identity and private publication policy.
        assert.equal(config.name,'rundo-local-preview');
        assert.equal(config.private,true);
        assert.deepEqual(config.dependencies??{},{});
        assert.deepEqual(config.exports??{},{});
      }else assert.match(config.name,/^@rundo\/[a-z][a-z0-9-]*$/);
      if(group==='packages')assert.equal(config.private,true,`Internal workspace ${config.name} must remain private`);
      assert.ok(!all.has(config.name),`Duplicate workspace: ${config.name}`);
      all.set(config.name,{...config,group,dir});
    }
  }
  return all;
}

test('Monorepo 跨目录依赖走已声明的公共入口，不绕过包边界',async()=>{
  const all=await workspaces();
  for(const workspace of all.values()){
    const editor=workspace.name==='rundo-local-preview';
    const base=editor?workspace.dir:resolve(workspace.dir,'src');
    for(const found of await readdir(base,{recursive:true,withFileTypes:true})){
      if(!found.isFile()||!/\.[cm]?[jt]sx?$/.test(found.name))continue;
      const file=resolve(found.parentPath,found.name);
      if(editor&&relative(base,file).split(sep).includes('node_modules'))continue;
      for(const specifier of imports(file,await readFile(file,'utf8'))){
        assert.equal(violation(workspace,file,specifier,all),undefined,`${relative(root,file)} → ${specifier} violates the workspace boundary`);
      }
    }
  }
});

test('边界检查覆盖动态字面量导入、未导出的子路径和不该共享的应用入口',async()=>{
  const all=await workspaces(), server=all.get('@rundo/server')!;
  const file=resolve(server.dir,'src/fake.ts');
  const result=imports(file,"import('@rundo/agent-drivers/private'); export * from '../../../packages/db/src/index.ts'; type T=import('@rundo/protocol').Runner;");
  assert.equal(result.length,3);
  assert.match(violation(server,file,result[0],all)!,/not public/);
  assert.match(violation(server,file,result[1],all)!,/relative path/);
  assert.equal(violation(server,file,result[2],all),undefined);
  assert.match(violation(server,file,'@rundo/cli',all)!,/entry point/);
  assert.equal(violation(server,file,'@rundo/web/runtime-assets',all),undefined);
  assert.match(violation(server,file,'@rundo/web/assets',all)!,/entry point/);
  assert.match(violation(server,file,'@rundo/web/src/workspace.ts',all)!,/entry point/);
  const web=all.get('@rundo/web')!;
  assert.match(violation(web,resolve(web.dir,'src/fake.ts'),'@rundo/server',all)!,/entry point/);
  assert.match(violation(web,resolve(web.dir,'src/fake.ts'),'@rundo/db',all)!,/declare/);
});


test('V2.0 scheduling core has no platform or adapter dependency',async()=>{
  const all=await workspaces(),core=all.get('@rundo/core')!,server=all.get('@rundo/server')!;
  assert.deepEqual(core.dependencies??{},{});
  for(const specifier of ['node:fs','node:child_process','@rundo/db','@rundo/agent-drivers','@rundo/server'])
    assert.match(violation(core,resolve(core.dir,'src/fake.ts'),specifier,all)!,/pure scheduling core/);
  assert.equal(violation(server,resolve(server.dir,'src/fake.ts'),'@rundo/core',all),undefined);
});

test('VS Code extension keeps its host-provided API and cannot import server internals',async()=>{
  const all=await workspaces(),editor=all.get('rundo-local-preview')!,server=all.get('@rundo/server')!;
  const entry=resolve(editor.dir,'extension.cjs');
  assert.equal(violation(editor,entry,'vscode',all),undefined);
  assert.match(violation(editor,entry,'@rundo/server',all)!,/entry point/);
  assert.match(violation(server,resolve(server.dir,'src/fake.ts'),'rundo-local-preview',all)!,/entry point/);
  assert.match(violation(editor,entry,'../../packages/db/src/index.ts',all)!,/relative path/);
});

test('relocated driver fixtures are not exported or transitively imported by the production workspaces',async()=>{
  const all=await workspaces(),drivers=all.get('@rundo/agent-drivers')!;
  const names=['http-mock','mock-sse','acp-v2-preview','codex-mock-driver','codex-sealed-account-probe'];
  const declared=Object.values(drivers.exports??{});
  const sources=await readdir(resolve(drivers.dir,'src'));
  for(const name of names){
    assert.ok(!declared.some(value=>value.endsWith('/'+name+'.ts')));
    assert.ok(!sources.includes(name+'.ts'));
    await readFile(resolve(root,'tests/helpers/agent-drivers',name+'.ts'));
  }
  for(const [old,newName] of [['mock','in-memory-driver'],['acp-mock-driver','acp-mock-driver']]){
    assert.ok(!declared.some(value=>value.endsWith('/'+old+'.ts')));
    assert.ok(!sources.includes(old+'.ts'));
    await readFile(resolve(root,'tests/helpers/agent-drivers',newName+'.ts'));
  }
  assert.match(violation(drivers,resolve(drivers.dir,'src/fake.ts'),'../../../tests/helpers/agent-drivers/http-mock.ts',all)!,/relative path/);
});

function runtimeImports(file:string,body:string){
  const source=ts.createSourceFile(file,body,ts.ScriptTarget.Latest,true);
  const found:string[]=[];
  const add=(node:ts.Node|undefined)=>{
    assert.ok(node&&ts.isStringLiteralLike(node),'production imports must point to literal modules');
    found.push(node.text);
  };
  function visit(node:ts.Node){
    if(ts.isImportDeclaration(node)){
      const clause=node.importClause;
      if(clause?.isTypeOnly)return;
      const names=clause?.namedBindings;
      if(!clause?.name&&names&&ts.isNamedImports(names)&&names.elements.length&&names.elements.every(name=>name.isTypeOnly))return;
      add(node.moduleSpecifier);
    }else if(ts.isExportDeclaration(node)){
      if(node.isTypeOnly)return;
      const names=node.exportClause;
      if(names&&ts.isNamedExports(names)&&names.elements.length&&names.elements.every(name=>name.isTypeOnly))return;
      if(node.moduleSpecifier)add(node.moduleSpecifier);
    }else if(ts.isImportEqualsDeclaration(node)&&ts.isExternalModuleReference(node.moduleReference)){
      if(!node.isTypeOnly)add(node.moduleReference.expression);
    }else if(ts.isCallExpression(node)&&(node.expression.kind===ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression)&&node.expression.text==='require'))){
      // Allow only the opt-in loader's checked physical file URL. Other computed imports
      // still fail the production traversal rather than escaping the dependency check.
      if(file===resolve(root,'packages/sdk/src/load-directory.ts')&&node.expression.kind===ts.SyntaxKind.ImportKeyword&&
        node.arguments.length===1&&node.arguments[0]?.getText(source)===
          "pathToFileURL(path).href+(selected?'?rundo-entry-sha256='+selected.sha256:'')")return;
      add(node.arguments[0]);
    }
    ts.forEachChild(node,visit);
  }
  visit(source);
  return found;
}

test('the SDK loader exception is specific to the verified entry URL, pin suffix and file',()=>{
  const loader=resolve(root,'packages/sdk/src/load-directory.ts');
  const checked="pathToFileURL(path).href+(selected?'?rundo-entry-sha256='+selected.sha256:'')";
  assert.deepEqual(runtimeImports(loader,'import('+checked+')'),[]);
  for(const expression of ['url.href','pathToFileURL(other).href',checked.replace('selected.sha256','userInput')])
    assert.throws(()=>runtimeImports(loader,'import('+expression+')'),/literal modules/);
  assert.throws(()=>runtimeImports(resolve(root,'apps/server/src/other.ts'),'import('+checked+')'),/literal modules/);
});

test('opt-in production HTTP listener imports no preview fixtures or mandatory Redis/Postgres clients',async()=>{
  const all=await workspaces(),server=all.get('@rundo/server')!;
  const visited=new Set<string>();
  const wanted=['@agentclientprotocol/sdk/experimental/v2','hono','hono/body-limit','@hono/node-server','zod'];
  async function walk(file:string){
    if(visited.has(file))return;
    const local=relative(root,file).split(sep).join('/');
    assert.match(local,/^(apps|packages)\//);
    assert.doesNotMatch(local,/(?:mock|fixture|preview|synthetic)/i);
    visited.add(file);
    for(const specifier of runtimeImports(file,await readFile(file,'utf8'))){
      if(specifier.startsWith('.')){
        await walk(resolve(dirname(file),specifier));
        continue;
      }
      if(specifier.startsWith('node:'))continue;
      const names=specifier.split('/');
      const dependency=all.get(names.splice(0,specifier.startsWith('@')?2:1).join('/'));
      if(!dependency){
        // Keep the pinned SDK's auth/status extension at the stdio boundary only.
        if(local==='packages/agent-drivers/src/node/acp-stdio.ts'&&specifier==='@agentclientprotocol/sdk/experimental/v2/unstable')continue;
        // The Stream client may load the pinned WebSocket library only
        // after obtaining a provider connection ticket. No static import.
        if(local==='apps/server/src/gateway/dingtalk.ts'&&specifier==='ws'){
          const code=await readFile(file,'utf8');
          assert.match(code,/const url=dingTalkStreamUrl\(registration\);\s*const \{WebSocket\}=await import\('ws'\);/);
          const others=runtimeImports(file,code.replace("await import('ws')","{}"));
          assert.ok(![...others].includes('ws'));
          continue;
        }
        // Only the opt-in server reply transport may load the official Feishu SDK.
        if(local==='apps/server/src/gateway/feishu-sdk.ts'&&specifier==='@larksuiteoapi/node-sdk')continue;
        assert.ok(wanted.includes(specifier),`Unexpected production dependency: ${specifier}`);
        continue;
      }
      const target=dependency.exports?.[names.length?'./'+names.join('/') : '.'];
      assert.ok(target);
      await walk(resolve(dependency.dir,target));
    }
  }
  // Traverse the real JS edges only: type references cannot activate preview code at runtime.
  await walk(resolve(server.dir,'src/runtime/loopback.ts'));
  assert.ok(!visited.has(resolve(root,'packages/db/src/runtime/ledger.ts')));
  await walk(resolve(server.dir,'src/runtime/app.ts'));
  assert.ok(visited.has(resolve(root,'packages/db/src/runtime/ledger.ts')));
  assert.ok(visited.has(resolve(root,'packages/protocol/src/execution.ts')));
  await walk(resolve(server.dir,'src/production-local-cli.ts'));
  // The standalone npm app must satisfy the same production constraints, including
  // its own browser grant, terminal onboarding, and the desktop bridge.
  const terminal=resolve(server.dir,'src/terminal');
  assert.ok(!visited.has(resolve(terminal,'local-onboarding.ts')));
  await walk(resolve(terminal,'installed.ts'));
  assert.ok(visited.has(resolve(terminal,'desktop.ts')));
  assert.ok(visited.has(resolve(root,'packages/protocol/src/local/codex.ts')));
});


test('Legacy server rehearsals live outside production workspaces',async()=>{
  const production=resolve(root,'apps/server/src');
  const helper=resolve(root,'tests/helpers/server/legacy-preview');
  const entries=await readdir(production,{recursive:true,withFileTypes:true});
  assert.deepEqual(entries.filter(item=>item.isFile()&&/^mock-.*[.]ts$/.test(item.name)).map(item=>item.name),[]);
  for(const item of entries){
    if(!item.isFile()||!/[.]ts$/.test(item.name))continue;
    const path=resolve(item.parentPath,item.name);
    assert.ok(!imports(path,await readFile(path,'utf8')).some(module=>/test-(?:dependencies|web-assets)[.]ts$/.test(module)||
       module==='@rundo/protocol/preview'||module==='@rundo/db/preview'),
      relative(production,path)+' imports a rehearsal dependency');
  }
  for(const path of ['app.ts','web-channel.ts','cloud-runner/mock-routes.ts']){
    await readFile(resolve(helper,path),'utf8');
  }
});

test('legacy CLI rehearsals belong to tests, not the production CLI',async()=>{
  const cli=resolve(root,'apps/cli/src');
  const files=await readdir(cli,{recursive:true,withFileTypes:true});
  assert.ok(!files.some(item=>item.isFile()&&(/^(?:mock-|main[.]ts$)/.test(item.name))));
  for(const item of files){
    if(!item.isFile()||!item.name.endsWith('.ts'))continue;
    const path=resolve(item.parentPath,item.name);
    assert.ok(!imports(path,await readFile(path,'utf8')).some(name=>
      ['@rundo/protocol/preview','@rundo/protocol/local-preview'].includes(name)));
  }
  await readFile(resolve(root,'tests/helpers/cli/legacy-preview/main.ts'),'utf8');
  const protocol=(await workspaces()).get('@rundo/protocol')!;
  assert.equal(Object.hasOwn(protocol.exports??{},'./local-preview'),false);
  assert.equal(Object.hasOwn(protocol.exports??{},'./preview'),false);
});

test('The default protocol API does not expose rehearsal contracts',async()=>{
  const live=await import('../../../packages/protocol/src/index.ts');
  const preview=await import('../../helpers/protocol/preview.ts');
  assert.ok(!Object.keys(live).some(name=>/^(Mock|Preview|ProtocolFixture|WebMock)/.test(name)));
  assert.equal(Object.hasOwn(live,'WebChannelSource'),false);
  assert.equal(typeof preview.assessMockWorkspaceRisk,'function');
  assert.equal(preview.Principal,live.Principal);
  const exports=imports('index.ts',await readFile(resolve(root,'packages/protocol/src/index.ts'),'utf8'));
  assert.ok(!exports.some(name=>/(?:mock-|preview-|workspace-risk[.]ts)/.test(name)));
});

test('Production src contains neither test helpers nor RUNDO_MOCK flags',async()=>{
  for(const workspace of (await workspaces()).values()){
    const source=resolve(workspace.dir,'src');
    const files=await readdir(source,{recursive:true,withFileTypes:true}).catch(error=>{
      if((error as NodeJS.ErrnoException).code==='ENOENT')return [];
      throw error;
    });
    for(const file of files){
      if(!file.isFile()||!/[.](?:[cm]?[jt]s|[jt]sx)$/.test(file.name))continue;
      const path=resolve(file.parentPath,file.name);
      const body=await readFile(path,'utf8');
      assert.doesNotMatch(body,/\bRUNDO_MOCK_[A-Z0-9_]+\b/,relative(root,path));
      for(const specifier of imports(path,body)){
        if(!specifier.startsWith('.'))continue;
        const target=relative(root,resolve(dirname(path),specifier));
        assert.ok(!/^tests(?:\/|\\|$)/.test(target),relative(root,path)+' imports '+target);
      }
    }
  }
});
