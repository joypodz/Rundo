import assert from 'node:assert/strict';
import {chmod,mkdir,mkdtemp,realpath,rename,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {workspaceCommand} from '../../helpers/cli/legacy-preview/commands/workspace.ts';
import {listLocalWorkspaceAliases} from '../../../packages/protocol/src/local/workspaces.ts';
import {ControlPlane} from '../../helpers/server/legacy-preview/control-plane.ts';
import {makeApp} from '../../helpers/server/legacy-preview/app.ts';
import {webSettingsScript} from '../../helpers/web/settings/panel.ts';
import {Ledger} from '../../helpers/server/data/index.ts';
import {MockDriver} from '../../helpers/agent-drivers/in-memory-driver.ts';

test('opt-in local workspace aliases expose no paths and invalidate revoked and unsafe entries',async t=>{
  const base=await realpath(await mkdtemp(join(tmpdir(),'rundo-workspace-view-'))),data=join(base,'state');
  const ledger=new Ledger(':memory:');
  t.after(async()=>{ledger.close();await rm(base,{recursive:true,force:true});});
  const env={RUNDO_DATA_DIR:data},owner={tenant:'preview',actor:'owner'};
  const auth=(request:Request)=>{
    const token=request.headers.get('authorization');
    return token==='Owner'?owner:token==='Channel'?{tenant:'mock-channel',actor:'mock-sender'}:undefined;
  };
  const plane=new ControlPlane(ledger,new MockDriver(),'preview-mock');
  const url='/v1/mock/local-workspace-aliases',cap='/v1/mock/capabilities';
  const headers={authorization:'Owner'};
  assert.equal((await makeApp(plane,auth).request(url,{headers})).status,404);
  let reads=0;
  const app=makeApp(plane,auth,undefined,undefined,undefined,false,undefined,false,false,undefined,
    undefined,undefined,false,undefined,undefined,undefined,()=>{reads++;return listLocalWorkspaceAliases(data);});
  assert.equal((await app.request(url)).status,401);
  assert.equal((await app.request(url,{headers:{authorization:'Channel'}})).status,404);
  assert.equal(reads,0);
  assert.doesNotMatch(await (await app.request(cap,{headers:{authorization:'Channel'}})).text(),/workspaceAliases/);
  assert.match(await (await app.request(cap,{headers})).text(),/"workspaceAliases":true/);
  assert.equal((await app.request(url,{headers,method:'POST'})).status,404);
  assert.deepEqual(await (await app.request(url,{headers})).json(),{mockOnly:true,workspaces:[]});
  const privateIds:string[]=[];
  for(const name of ['good','revoked','swap','restricted','bad-config']){
    const directory=join(base,'path-'+name);
    await mkdir(directory,{mode:0o700});
    await writeFile(join(directory,'private.txt'),'must not appear');
    const grant=await workspaceCommand(['add',name,directory],base,env);
    assert.ok('id' in grant);privateIds.push(grant.id);
  }
  await workspaceCommand(['revoke','revoked'],base,env);
  await rename(join(base,'path-swap'),join(base,'displaced'));
  await symlink(join(base,'displaced'),join(base,'path-swap'));
  await chmod(join(base,'path-restricted'),0o000);
  const catalog=join(data,'.rundo-workspaces');
  await chmod(join(catalog,'bad-config.json'),0o644);
  await symlink(join(catalog,'good.json'),join(catalog,'forged.json'));
  const response=await app.request(url,{headers});
  assert.equal(response.headers.get('cache-control'),'no-store');
  const text=await response.text();
  assert.deepEqual(JSON.parse(text),{mockOnly:true,workspaces:[
    {alias:'bad-config',state:'unavailable'},{alias:'good',state:'available'},
    {alias:'restricted',state:'unavailable'},{alias:'swap',state:'unavailable'},
  ]});
  assert.ok(!text.includes(base)&&!text.includes('private.txt')&&!text.includes('must not appear'));
  for(const uuid of privateIds)assert.ok(!text.includes(uuid));
  await chmod(join(base,'path-restricted'),0o700);
  await chmod(catalog,0o755);
  const rejected=await app.request(url,{headers});
  assert.equal(rejected.status,503);
  assert.doesNotMatch(await rejected.text(),/good|path-/);
});

test('settings render only validated aliases and discard a late reply once closed',async()=>{
  type Action=()=>unknown;
  const handlers=new Map<string,Action>(),nodes=new Map<string,{textContent:string;hidden:boolean}>();
  function by(name:string){
    const node=nodes.get(name)??{textContent:'',hidden:false};
    nodes.set(name,node);
    return Object.assign(node,{setAttribute(){},addEventListener(_event:string,action:Action){handlers.set(name,action);}});
  }
  let waitForReply:Promise<unknown>;
  type Controller={open():void;close():void;refresh():void};
  let controller:Controller;
  const sandbox={
    by,token:'Owner',inboxView:undefined,operation:undefined as AbortController|undefined,lock(){},catalogPanelChange(){},pairInventoryPanelChange(){},threadPreviewPanelChange(){},
    request:()=>waitForReply,
    async act(work:(run:AbortController)=>unknown){
      const run=new AbortController();sandbox.operation=run;controller.refresh();
      try{return await work(run);}
      finally{sandbox.operation=undefined;controller.refresh();}
    },
  };
  controller=vm.runInNewContext(webSettingsScript+
    '\n({open(){settingsActive=true;settingsTab("nodes");},close(){settingsRevision++;settingsActive=false;settingsTab("");},refresh(){aliasControls(!operation);}})',sandbox) as Controller;
  controller.open();
  waitForReply=Promise.resolve({mockOnly:true,workspaces:[{alias:'fixture',state:'available',path:'/private'}]});
  await handlers.get('settings-workspace-read')!();
  const output=by('settings-workspace-output');
  assert.equal(output.textContent,'fixture：可用');
  waitForReply=Promise.resolve({mockOnly:true,workspaces:[{alias:'<unsafe>',state:'available'}]});
  await assert.rejects(async()=>handlers.get('settings-workspace-read')!(),/workspace aliases/);
  assert.equal(output.textContent,'');
  const late=Promise.withResolvers<unknown>();waitForReply=late.promise;
  const rendering=handlers.get('settings-workspace-read')!();
  controller.close();
  late.resolve({mockOnly:true,workspaces:[{alias:'fixture',state:'available'}]});
  await rendering;
  assert.equal(output.textContent,'');
});
