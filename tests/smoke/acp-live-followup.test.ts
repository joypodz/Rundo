import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it,vi} from 'vitest';
import {initialPromptWithRules} from '../../packages/core/src/index.ts';
import {runApprovedAcpTurn} from '../../packages/agent-drivers/src/node/acp-session.ts';

it.each([['steer',false],['queue',false],['steer',true],['queue',true]] as const)(
  'delivers one approved live %s in the original ACP session (rules=%s)',async(mode,withRules)=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'rundo-live-followup-')));
  try{
    const executable=await realpath(process.execPath),peer=fileURLToPath(new URL('../helpers/acp-v2-live-followup-peer.mjs',import.meta.url));
    const output=vi.fn(),settle=vi.fn();
    const claim=vi.fn().mockReturnValueOnce({id:'follow-up-id',mode,text:'approved supplement'}).mockReturnValue(undefined);
    await mkdir(join(root,'.git','info'),{recursive:true});
    const projectFiles=[['AGENTS.md','original project instructions\n'],['.git/info/exclude','original ignore patterns\n']] as const;
    for(const [name,bytes] of projectFiles)await writeFile(join(root,name),bytes,{flag:'wx'});
    const prompt=withRules?initialPromptWithRules('first',[{body:'global fixture rule'}],[{body:'project fixture rule'}]):'first';
    const result=await runApprovedAcpTurn({executable,cwd:root,args:[peer,mode,Buffer.from(prompt).toString('base64')]},
      {owner:'fixture-owner',workspace:'fixture-workspace',root},{taskId:'fixture',key:'fixture:start',prompt},
      ()=>true,output,undefined,undefined,undefined,undefined,undefined,{claim,settle});
    expect(result.stopReason).toBe('end_turn');
    expect(output.mock.calls.map(([event])=>event.text)).toEqual(['first','second']);
    expect(settle).toHaveBeenCalledExactlyOnceWith('follow-up-id','next');
    for(const [name,bytes] of projectFiles)expect(await readFile(join(root,name),'utf8')).toBe(bytes);
  }finally{await rm(root,{recursive:true,force:true});}
});
