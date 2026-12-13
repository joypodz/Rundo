import {describe,expect,it} from 'vitest';
import {prepareAcpEcho} from '../../packages/agent-drivers/src/node/acp-stdio.ts';
import {matchAcpEcho} from '../../packages/agent-drivers/src/node/acp-echo.ts';

const start={sessionUpdate:'state_update',state:'running',background:[]} as const;
const end={sessionUpdate:'state_update',state:'idle',stopReason:'end_turn',background:[]} as const;
const echo=(text='approved',messageId='own')=>({sessionUpdate:'user_message_chunk' as const,messageId,
  content:{type:'text' as const,text}});
const agent={sessionUpdate:'agent_message_chunk' as const,messageId:'agent',content:{type:'text' as const,text:'fixture'}};

describe('Codex session title admission',()=>{
  type Args=Parameters<typeof prepareAcpEcho>;
  const bridge='@agentclientprotocol/codex-acp';
  const agent={cwd:'/example',executable:'/example/node',args:[],codexLaunch:{
    adapter:{path:'/example/bridge.mjs',revision:'a'.repeat(64)}}};
  const signal=new AbortController().signal;
  const init=(name:string,title:boolean):Args[2]=>({
    protocolVersion:2,info:{name,version:'2.13.0'},capabilities:{session:title?{title:{}}:{}},
  });
  it('does not send a title for generic or unbound peers and tolerates absent capability',async()=>{
    const silent={} as Args[1];
    expect(await prepareAcpEcho(agent,silent,init('other',true),'new',signal)).toBe(false);
    expect(await prepareAcpEcho({...agent,codexLaunch:undefined},silent,init(bridge,true),'new',signal)).toBe(false);
    expect(await prepareAcpEcho(agent,silent,init(bridge,false),'new',signal)).toBe(true);
  });
  it('sends a constant title to the new session and rejects an inconsistent acknowledgement',async()=>{
    const calls:unknown[]=[];
    const ctx={async request(_method:unknown,payload:unknown,options:unknown){
      calls.push([payload,options]);return {title:'unexpected'};
    }} as unknown as Args[1];
    await expect(prepareAcpEcho(agent,ctx,init(bridge,true),'new',signal)).rejects.toThrow('标题未确认');
    expect(calls).toEqual([[{sessionId:'new',title:'Rundo'},{cancellationSignal:signal,stopWaitingOnCancel:true}]]);
  });
});

describe('ACP text receipts',()=>{
  it('requires exact acknowledgement even if the Codex running event preceded the prompt reply',()=>{
    const accept=matchAcpEcho('own','approved',true);
    expect(accept({...start,background:[]},false)).toBeUndefined();
    expect(accept(echo(),false)).toEqual(start);
    expect(accept(agent,true)).toBe(agent);
    expect(accept({...end,background:[]},true)).toEqual(end);
  });
  it('does not admit a stale start separated by an idle or unrelated output',()=>{
    for(const event of [{...end,background:[]},agent,{...start,state:'unknown' as const,background:[]},
      {...agent,sessionUpdate:'agent_thought_chunk' as const}]){
      const accept=matchAcpEcho('own','approved',true);
      accept({...start,background:[]},false);
      expect(accept(event,false)).toBeUndefined();
      expect(accept(echo(),false)).toBeUndefined();
    }
  });
  it('keeps only running evidence across Codex notices, usage and command-list updates',()=>{
    const accept=matchAcpEcho('own','approved',true);
    expect(accept({...start,background:[]},false)).toBeUndefined();
    expect(accept({sessionUpdate:'notice',severity:'warning',title:'private'},false)).toBeUndefined();
    expect(accept({sessionUpdate:'usage_update',used:100,size:1000},false)).toBeUndefined();
    expect(accept({sessionUpdate:'available_commands_update',availableCommands:[]},false)).toBeUndefined();
    expect(accept(echo(),false)).toEqual(start);
    expect(accept(agent,true)).toBe(agent);
  });
  it('keeps a labelled handoff block distinct and requires both text frames in order',()=>{
    const accept=matchAcpEcho('own',[{type:'text',text:'one'},{type:'text',text:'two'}],true);
    accept({...start,background:[]},false);
    expect(accept(echo('one'),false)).toBeUndefined();
    expect(accept(echo('two'),false)).toEqual(start);
    expect(()=>accept(echo('two'),true)).toThrow('归属');
  });
  it('rejects another message, rewritten text and repeated prompts',()=>{
    for(const event of [echo('approved','other'),echo('not approved')]){
      const accept=matchAcpEcho('own','approved',true);
      expect(()=>accept(event,false)).toThrow('归属');
    }
    const accept=matchAcpEcho('own','approved',true);
    expect(accept(echo(),false)).toBeUndefined();
    expect(()=>accept(echo(),false)).toThrow('归属');
  });
  it('does not relax the generic ACP echo contract or borrow the preceding run',()=>{
    const accept=matchAcpEcho('own','approved',false);
    for(const event of [{...start,background:[]},echo(),agent,{sessionUpdate:'user_message' as const,messageId:'own'}])
      expect(accept(event,false)).toBeUndefined();
    expect(accept({...start,background:[]},false)).toEqual(start);
    expect(()=>accept({sessionUpdate:'user_message',messageId:'other'},true)).toThrow('归属');
  });
});
