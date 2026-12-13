import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {startHostedPluginRuntime} from '../apps/server/src/runtime/hosted-plugin.ts';
import {initLocalToken,readLocalToken} from '../packages/protocol/src/local/token.ts';
import {installedZod,npmEnv,stagePrivateSdk} from './stage-private-sdk.ts';

assert.equal(process.argv.length,2);
const child=promisify(execFile);
const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-detached-sdk-')));
const home=join(root,'home'),consumer=join(root,'consumer'),plugins=join(consumer,'plugins');
const old=process.env.RUNDO_PLUGINS_DIR;
let live:Awaited<ReturnType<typeof startHostedPluginRuntime>>|undefined;
try{
  await mkdir(home,{mode:0o700});await mkdir(plugins,{mode:0o700,recursive:true});
  const {archive,zodVersion}=await stagePrivateSdk(root);
  const npm=(args:string[])=>child('npm',args,{cwd:consumer,env:npmEnv(home),timeout:20_000});
  // Use the lockfile-installed public dependency as a local archive; never consult a registry.
  const zodArchive=join(root,'zod-'+zodVersion+'.tgz');
  // The SDK already uses npm pack. Its offline, no-scripts environment works on
  // both Linux and macOS and does not depend on GNU-specific tar transforms.
  const packed=await npm(['pack','--json','--pack-destination',root,await realpath(installedZod)]);
  assert.equal(JSON.parse(packed.stdout)[0].filename,'zod-'+zodVersion+'.tgz');
  await writeFile(join(consumer,'package.json'),JSON.stringify({name:'external-rundo-fixture',private:true,type:'module'}));
  await npm(['install','--no-package-lock','--no-save',archive,zodArchive]);
  assert.equal(await realpath(join(consumer,'node_modules/@rundo/sdk')),join(consumer,'node_modules/@rundo/sdk'));
  const src=join(consumer,'detached.mts');
  await writeFile(src,`import {RundoPluginApiVersion,type RundoPlugin,type StateBus,type WebExtensionV1} from '@rundo/sdk';
export type AdvisorySignal=Parameters<StateBus['publish']>[1];
const extension={schemaVersion:1,id:'fixture.activity',title:'Activity',version:'1.0.0',
  page:{description:'Personal activity',checklist:['Start review','Read outcomes']},
  actions:[{id:'open',type:'activity',label:'View',lane:'running'}]} satisfies WebExtensionV1;
// @ts-expect-error UI contributions cannot declare executable code.
const unsafe={...extension,script:'not-executed'} satisfies WebExtensionV1;
export default {
  id: 'detached', apiVersion: RundoPluginApiVersion,
  setup(context) {
    let started = false;
    context.registerDriver('fixture', {
      capabilities:{protocolVersion:1,execution:'hosted',recoveryLookup:false,cancellation:false},
      async start(request) {
        if(started || request.prompt !== 'approved detached fixture') throw Error('unexpected start');
        started=true;return {externalId:'detached-run'};
      },
      async getStatus() {
        return started ? {state:'succeeded',summary:'detached SDK receipt'} : {state:'running'};
      },
    });
  },
} satisfies RundoPlugin;
`);
  const tsc=fileURLToPath(new URL('../node_modules/typescript/bin/tsc',import.meta.url));
  await child(process.execPath,[tsc,'--strict','--target','es2024','--module','nodenext',
    '--outDir',plugins,src],{cwd:consumer,env:{PATH:process.env.PATH,HOME:home},timeout:20_000});
  const entry=join(plugins,'detached.mjs');
  const directory=join(root,'state');
  await initLocalToken(directory);
  const ownerToken=await readLocalToken(directory);
  const runtimeConfig={directory,tenant:'fixture',owner:'owner',port:0,driver:'detached:fixture',deploymentRevision:'v1'};
  process.env.RUNDO_PLUGINS_DIR=plugins;
  live=await startHostedPluginRuntime({...runtimeConfig,entrySha256:await sha(entry)});
  const request=(path:string,body?:object)=>fetch(live!.url+'/v1/runtime/tasks'+path,{
    method:body?'POST':'GET',headers:{authorization:'Bearer rundo-owner-'+ownerToken,'content-type':'application/json'},
    body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(2000),
  });
  const submitted=await request('',{messageId:randomUUID(),text:'approved detached fixture'});
  assert.equal(submitted.status,201);
  const {task}=await submitted.json() as {task:{id:string;state:string;approval:{id:string;state:string;actionDigest:string}}};
  assert.equal(task.state,'queued');assert.equal(task.approval.state,'pending');
  const current=await (await request('/'+task.id)).json() as {task:{executionSummary?:string}};
  assert.equal(current.task.executionSummary,undefined);
  assert.equal((await request('/'+task.id+'/approval',{decision:'approve',approvalId:task.approval.id,
    actionDigest:task.approval.actionDigest})).status,200);
  const stop=AbortSignal.timeout(5000);
  for(;;){
    const {task:result}=await (await request('/'+task.id)).json() as {task:{state:string;executionSummary?:string}};
    if(result.state==='succeeded'){
      assert.equal(result.executionSummary,'detached SDK receipt');break;
    }
    assert.notEqual(result.state,'failed');
    await wait(50,undefined,{signal:stop});
  }
  await live.close();live=undefined;
  const bad=join(consumer,'incompatible');
  await mkdir(bad,{mode:0o700});
  const invalid=join(bad,'detached.mjs');
  const marker=join(bad,'setup-called');
  await writeFile(invalid,"import {writeFileSync} from 'node:fs';export default {id:'detached',apiVersion:999,setup(){writeFileSync(" + JSON.stringify(marker) + ",'called');}};\n");
  process.env.RUNDO_PLUGINS_DIR=bad;
  await assert.rejects(startHostedPluginRuntime({...runtimeConfig,entrySha256:await sha(invalid)}),/扩展加载或注册失败/);
  await assert.rejects(readFile(marker),{code:'ENOENT'});
  console.log('独立目录离线安装 SDK 验收通过：类型编译、固定入口加载、Web 审批与执行、拒绝不兼容版本。');
}finally{
  await live?.close();
  if(old===undefined)delete process.env.RUNDO_PLUGINS_DIR;else process.env.RUNDO_PLUGINS_DIR=old;
  await rm(root,{recursive:true,force:true});
}

async function sha(path:string){return createHash('sha256').update(await readFile(path)).digest('hex');}
