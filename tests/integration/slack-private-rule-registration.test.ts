import {mkdtemp,mkdir,realpath,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {expect,it} from 'vitest';
import {initLocalToken} from '../../packages/protocol/src/local/token.ts';
import {enrollLocalRuntime} from '../../apps/server/src/runtime/local-enrollment.ts';
import {startLocalRuntime} from '../../apps/server/src/runtime/local.ts';

it.skipIf(process.getuid===undefined)('only the private registered SQLite entry accepts the opt-in; it serves the owner view without launching an Agent',async()=>{
  const temp=await realpath(await mkdtemp(join(tmpdir(),'slack-private-boot-'))),home=join(temp,'home'),root=join(temp,'work');
  let running:Awaited<ReturnType<typeof startLocalRuntime>>|undefined;
  try{
    await mkdir(root);await initLocalToken(home);
    const config={directory:home,owner:'owner',tenant:'local',port:0,memories:true,privateSlackRuleWorkspace:'project',
      agent:{workspace:'project',root,executable:await realpath(process.execPath),args:[]},
      slack:{team:'TEAM',app:'APP',user:'USER',channel:'CHAT',bot:'BOT',signingSecret:'s'.repeat(32)}};
    await expect(enrollLocalRuntime(config)).rejects.toThrow(); // shared/PG callers do not opt in
    await expect(enrollLocalRuntime({...config,privateSlackRuleWorkspace:'wrong'},'sqlite')).rejects.toThrow();
    await expect(enrollLocalRuntime({...config,memories:false},'sqlite')).rejects.toThrow();
    const registration=await enrollLocalRuntime(config,'sqlite');
    const headers={authorization:'Bearer rundo-owner-'+registration.ownerToken};registration.close();
    running=await startLocalRuntime(config);
    const uri=running.url+'/v1/runtime/private-slack-rules';
    expect((await fetch(uri)).status).toBe(401);
    expect(await(await fetch(uri,{headers})).json()).toEqual({items:[]});
    expect((await(await fetch(running.url+'/v1/runtime/tasks/features',{headers})).json()).privateSlackReviews).toBe(true);
  }finally{await running?.close();await rm(temp,{recursive:true,force:true});}
});
