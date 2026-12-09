import {mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {withLocalAcpV2} from '../../packages/agent-drivers/src/node/acp-stdio.ts';
import {AcpSelectionUnconfirmed,promptWithApprovedAcpSelection,type ApprovedAcpSelection} from '../../packages/agent-drivers/src/node/acp-selection.ts';

const explicit:ApprovedAcpSelection={model:{configId:'engine',value:'fixture/b'},effort:{configId:'depth',value:'heavy'}};
const peer=fileURLToPath(new URL('../helpers/acp-v2-selection-peer.mjs',import.meta.url));
async function exercise(scenario:string,selection:ApprovedAcpSelection|undefined){
  const cwd=await realpath(await mkdtemp(join(tmpdir(),'rundo-choice-fence-'))),log=join(cwd,'wire');
  let authorized=true;
  try{
    const run=withLocalAcpV2({executable:await realpath(process.execPath),args:[peer,scenario,log],cwd},3500,undefined,async(ctx,_init,_stop,admission)=>{
      const session=await ctx.buildSession({cwd,additionalDirectories:[],mcpServers:[]}).start({cancellationSignal:admission});
      try{
        return await promptWithApprovedAcpSelection(session,selection,'synthetic',{
          idempotencyKey:'selection:first',signal:admission,authorized:()=>authorized,
          async assertReady(){
            if(scenario==='stale'){
              await writeFile(log+'.release','ready');
              expect((await session.nextUpdate(admission)).update.sessionUpdate).toBe('config_option_update');
            }
            if(scenario==='revoked')authorized=false;
          },
        });
      }finally{session.dispose();}
    });
    const result=await run.then(value=>({value,error:undefined}),error=>({value:undefined,error}));
    const frames=(await readFile(log,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
    expect(frames.slice(0,2).map(f=>f.method)).toEqual(['initialize','session/new']);
    expect(frames.slice(2).every(f=>f.sessionId==='fixture-owned-session')).toBe(true);
    return {...result,writes:frames.slice(2).map(f=>f.configId??f.method),prompt:frames.find(f=>f.method==='session/prompt')};
  }finally{await rm(cwd,{recursive:true,force:true});}
}

it('sets the exact model then its newly advertised reasoning option before one attributed prompt',async()=>{
  const r=await exercise('apply',explicit);
  expect(r.error).toBeUndefined();
  expect(r.value?.messageId).toBe('fixture-insertion');
  expect(r.writes).toEqual(['engine','depth','session/prompt']);
  expect(r.prompt).toMatchObject({model:'fixture/b',effort:'heavy',key:'selection:first'});
});
it.each([
  ['removed',['engine']],['clamp',['engine','depth']],['revert-model',['engine','depth']],
  ['refuse-model',['engine']],['stale',['engine','depth']],['none',[]],
] as const)('stops before a prompt on %s without retrying a configuration write',async(scenario,writes)=>{
  const r=await exercise(scenario,explicit);
  expect(r.error).toBeInstanceOf(AcpSelectionUnconfirmed);
  expect(r.writes).toEqual(writes);
});
it('rechecks authorization after the last async boundary before prompting',async()=>{
  const r=await exercise('revoked',explicit);
  expect(r.error?.message).toContain('启动许可已失效');
  expect(r.writes).toEqual(['engine','depth']);
});
it.each([['unchanged',explicit],['none',undefined]] as const)('does not rewrite an unchanged choice or invent a default (%s)',async(scenario,selection)=>{
  const r=await exercise(scenario,selection);
  expect(r.value?.messageId).toBe('fixture-insertion');
  expect(r.writes).toEqual(['session/prompt']);
});
