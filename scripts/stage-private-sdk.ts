import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run=promisify(execFile);
const repo=fileURLToPath(new URL('../',import.meta.url));
const installedZod=join(repo,'packages/protocol/node_modules/zod');
const manifest=async(path:string)=>JSON.parse(await readFile(path,'utf8')) as {name:string;version:string};
const npmEnv=(home:string)=>({PATH:process.env.PATH,HOME:home,npm_config_cache:join(home,'cache'),
  npm_config_userconfig:'/dev/null',npm_config_globalconfig:join(home,'global-npmrc'),npm_config_offline:'true',
  npm_config_ignore_scripts:'true',npm_config_audit:'false',npm_config_fund:'false'});

/** Build a detached private SDK tarball without publishing or reading registry credentials. */
export async function stagePrivateSdk(output:string){
  const dest=await realpath(output);
  assert.ok(isAbsolute(output)&&output===dest,'Use a physical absolute output directory');
  const work=await mkdtemp(join(tmpdir(),'rundo-sdk-build-'));
  const build=join(work,'build'),home=join(work,'home');
  try{
    await Promise.all([mkdir(home,{mode:0o700}),mkdir(build,{mode:0o700})]);
    const sdk=await manifest(join(repo,'packages/sdk/package.json')),zod=await manifest(join(installedZod,'package.json'));
    assert.equal(sdk.name,'@rundo/sdk');assert.equal(zod.name,'zod');
    assert.match(sdk.version,/^\d+\.\d+\.\d+$/);assert.match(zod.version,/^\d+\.\d+\.\d+$/);
    const config=join(work,'tsup.config.mjs');
    // Resolve Rundo's source contracts into the declaration bundle, not into private workspace dependencies.
    await writeFile(config,'export default '+JSON.stringify({entry:['packages/sdk/src/index.ts'],format:['esm'],
      target:'node24',outDir:build,dts:{compilerOptions:{baseUrl:repo,paths:{
        '@rundo/agent-drivers':['./packages/agent-drivers/src/index.ts'],
        '@rundo/core':['./packages/core/src/state-bus.ts'],
        '@rundo/protocol':['./packages/protocol/src/index.ts'],
        '@rundo/protocol/sandbox':['./packages/protocol/src/sandbox.ts'],
      }}}})+'\n',{mode:0o600});
    await run(process.execPath,[join(repo,'apps/cli/node_modules/tsup/dist/cli-default.js'),'--config',config],
      {cwd:repo,env:{PATH:process.env.PATH,HOME:home},timeout:25_000});
    const definitions=await readFile(join(build,'index.d.ts'),'utf8');
    assert.ok(definitions.includes('interface RundoPlugin')&&!/['"](?:@rundo\/|\.\/|\.\.\/|\/)/.test(definitions),
      'SDK declaration bundle still depends on the checkout');
    await writeFile(join(build,'package.json'),JSON.stringify({...sdk,private:true,type:'module',engines:{node:'>=24'},
      exports:{'.':{types:'./index.d.ts',import:'./index.js'}},files:['index.js','index.d.ts'],
      dependencies:{zod:zod.version}},null,2)+'\n',{mode:0o600,flag:'wx'});
    // Reserve a fresh directory under the operator's output, so pack cannot overwrite another artifact.
    const staging=await mkdtemp(join(dest,'rundo-sdk-'));
    try{
      const {stdout}=await run('npm',['pack','--json','--pack-destination',staging,build],{cwd:work,env:npmEnv(home),timeout:15_000});
      const [{filename}]=JSON.parse(stdout) as [{filename:string}];
      assert.equal(filename,'rundo-sdk-'+sdk.version+'.tgz');
      return {archive:join(staging,filename),zodVersion:zod.version};
    }catch(error){await rm(staging,{recursive:true,force:true});throw error;}
  }finally{await rm(work,{recursive:true,force:true});}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  assert.equal(process.argv.length,3,'Usage: node scripts/stage-private-sdk.ts /absolute/output/directory');
  console.log(JSON.stringify(await stagePrivateSdk(process.argv[2])));
}

export {installedZod,npmEnv};
