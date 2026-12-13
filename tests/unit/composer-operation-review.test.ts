import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {operationReviews,projectCommandReview} from '../../packages/core/src/session/operation-review.ts';
import {codexFastMode} from '../../packages/agent-drivers/src/node/acp-selection.ts';

it('projects only an exact, single-use command rooted in the enrolled workspace',()=>{
  const cwd='/fixture',command='echo synthetic';
  const toolCall={kind:'execute',status:'pending',toolCallId:'id',rawInput:{cwd,command}};
  const subject={type:'tool_call',toolCall};
  const once={kind:'allow_once',optionId:'allow_once'},deny={kind:'reject_once',optionId:'reject_once'};
  const options=[once,deny];
  expect(projectCommandReview({subject,options},cwd)).toEqual({callId:'id',operation:{command}});
  for(const change of [{cwd:'/other'},{command:' '},{command:'echo \u202Eunsafe'},{command:'x\ny'},
    {url:'file://other'},{writeAllowed:true},{additionalPermissions:{network:true}}]){
    const rawInput={...toolCall.rawInput,...change};
    expect(projectCommandReview({subject:{...subject,toolCall:{...toolCall,rawInput}},options},cwd)).toBeUndefined();
  }
  for(const choices of [[once],[once,deny,deny],[{...once,kind:'allow_always'},deny],[once,{...once,optionId:'other'},deny]])
    expect(projectCommandReview({subject,options:choices},cwd)).toBeUndefined();
});

it('keeps a command on the original live writer and invalidates expired, aborted or already answered requests',async()=>{
  const owner={actor:'alice',tenant:'lab'},id=randomUUID(),run=randomUUID();
  const check={...owner,externalId:run,taskId:id,workspace:'tests',command:'echo synthetic'};
  let now=200;
  const reviews=operationReviews(owner,randomUUID,()=>now);
  try{
    const signal=new AbortController(),first=reviews.review(check,signal.signal);
    const original=reviews.view(owner,id,run)!;
    expect(await reviews.review(check,signal.signal)).toBe(false);
    for(const [actor,task,writer] of [[{...owner,actor:'bob'},id,run],[{...owner,tenant:'other'},id,run],
      [owner,randomUUID(),run],[owner,id,randomUUID()]] as const){
      expect(reviews.view(actor,task,writer)).toBeUndefined();
      expect(reviews.decide(actor,task,writer,original.id,true)).toBe(false);
    }
    now=original.expiresAt;
    expect(reviews.activeIds()).toEqual([]);
    expect(reviews.decide(owner,id,run,original.id,true)).toBe(false);
    signal.abort();expect(await first).toBe(false);
    const next=new AbortController(),second=reviews.review(check,next.signal);
    expect(reviews.decide(owner,id,run,original.id,true)).toBe(false);
    const current=reviews.view(owner,id,run)!;
    expect(reviews.decide(owner,id,run,current.id,true)).toBe(true);
    expect(await second).toBe(true);
    expect(reviews.decide(owner,id,run,current.id,true)).toBe(false);
    const last=reviews.review(check,next.signal);
    reviews.close();expect(await last).toBe(false);
    expect(await reviews.review(check,next.signal)).toBe(false);
  }finally{reviews.close();}
});

it('accepts distinct Codex boolean and select speed controls without inferring capability from a label',()=>{
  const speed={configId:'fast-mode',category:'speed',type:'boolean',currentValue:false};
  expect(codexFastMode([speed])).toBe(false);
  expect(codexFastMode([speed,speed])).toBeUndefined();
  expect(codexFastMode([{...speed,configId:'fast',name:'fast-mode'}])).toBeUndefined();
  expect(codexFastMode([{...speed,type:'select',options:[{value:'on'},{value:'off'}],currentValue:'on'}])).toBe(true);
});
