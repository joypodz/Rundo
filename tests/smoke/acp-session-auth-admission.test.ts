import {mkdtemp,readFile,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {runApprovedAcpTurn} from '../../packages/agent-drivers/src/node/index.ts';

it.each([
  ['authenticated',true],['not_required',true],
  ['unauthenticated',false],['future-state',false],['method-error',false],['legacy-login-only',false],
] as const)('checks %s on the same ACP process before sending any task text',async(scenario,allow)=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-acp-turn-auth-')));
  try{
    const log=join(root,'synthetic-methods.log');
    const resolved=await realpath(process.execPath);
    const peer=fileURLToPath(new URL('../helpers/acp-authenticated-session-peer.mjs',import.meta.url));
    const output=vi.fn();
    const run=runApprovedAcpTurn({executable:resolved,args:[peer,scenario,log],cwd:root},
      {owner:'owner',workspace:'isolated',root},{taskId:'fixture',key:'fixture:start',prompt:'synthetic should remain private until authentication'},
      ()=>true,output);
    if(allow){
      await expect(run).resolves.toMatchObject({stopReason:'end_turn'});
      expect(output).toHaveBeenCalledExactlyOnceWith({messageId:'auth-reply',text:'fixture authenticated output'});
    }else{
      await expect(run).rejects.toThrow('ACP 任务未获得可归属的执行许可');
      expect(output).not.toHaveBeenCalled();
    }
    expect((await readFile(log,'utf8')).trim().split('\n')).toEqual([
      'initialize',...(scenario==='legacy-login-only'?[]:['auth/status']),
      ...(allow?['session/new','session/prompt']:[]),
    ]);
  }finally{await rm(root,{recursive:true,force:true});}
},8000);
