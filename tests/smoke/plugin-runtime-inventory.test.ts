import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {copyFile,mkdir,mkdtemp,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {initLocalToken,readLocalToken} from '../../packages/protocol/src/local/token.ts';

it.skipIf(!['linux','darwin'].includes(process.platform)).each(['server','web'])('%s production CLI loads an opt-in plugin without letting it control owner auth',async mode=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-plugin-runtime-')));
  const plugins=join(root,'plugins'),directory=join(root,'state'),config=join(directory,'server.json');
  try{
    await mkdir(plugins,{mode:0o700});
    await copyFile(new URL('../helpers/plugins/demo.mjs',import.meta.url),join(plugins,'demo.mjs'));
    await initLocalToken(directory);
    const token=await readLocalToken(directory);
    await writeFile(config,JSON.stringify({directory,tenant:'fixture',owner:'operator',port:0,
      agent:{workspace:'fixture',root,executable:await realpath(process.execPath),args:[]}}),{mode:0o600});
    const executable=fileURLToPath(new URL('../../apps/server/src/production-local-cli.ts',import.meta.url));
    const web=fileURLToPath(new URL('../../apps/cli/src/production-cli.ts',import.meta.url));
    const cli=spawn(process.execPath,mode==='web'?[web,'up','--web']:[executable,'--config',config],{cwd:root,env:{RUNDO_HOME:directory,RUNDO_PLUGINS_DIR:plugins},stdio:['ignore','pipe','pipe']});
    const closed=once(cli,'close');
    const timeout=AbortSignal.timeout(5000);
    let diagnostic='';
    cli.stderr.on('data',part=>{if(diagnostic.length<320)diagnostic+=String(part);});
    try{
      const boot=await new Promise<{ready:boolean;url:string}>((resolve,reject)=>{
        timeout.addEventListener('abort',()=>reject(Error('startup timed out')),{once:true});
        cli.once('error',reject);cli.once('close',()=>reject(Error(diagnostic||'startup exited')));
        let data='';
        cli.stdout.on('data',part=>{
          data+=String(part);
          const line=data.indexOf('\n');
          if(line<0)return;
          try{resolve(JSON.parse(data.slice(0,line)));}catch(error){reject(error);}
        });
      });
      expect(boot.ready).toBe(true);
      const request=boot.url+'/v1/runtime/tasks/features';
      expect((await fetch(request,{signal:timeout})).status).toBe(401);
      const result=await fetch(request,{signal:timeout,headers:{authorization:'Bearer rundo-owner-'+token}});
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({operatorSettings:{driver:'local-acp',plugins:['demo']}});
    }finally{cli.kill('SIGTERM');await closed;}
  }finally{await rm(root,{recursive:true,force:true});}
},15_000);
