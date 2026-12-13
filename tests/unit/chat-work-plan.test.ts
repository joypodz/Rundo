import {Script} from 'node:vm';
import {expect,it} from 'vitest';
import {planWork} from '../../apps/web/src/chat/work-plan.ts';
import {workPlanJs} from '../../apps/web/src/chat/browser-sources.ts';
import {webContinuationTarget} from '../../packages/core/src/routing/web-continuation.ts';

const web=new Script('('+workPlanJs+')').runInNewContext() as typeof planWork;
const invoice={id:'a',text:'请梳理发票导出，修正 FIN-128 的样式'};
const login={id:'b',text:'梳理登录改版的清单 AUTH-7，检查 login.ts'};
const research={id:'c',text:'评估 Citrus Notebook 和 Maple Mail 的通知设置'};
const all=[invoice,login,research];

it('separates references, ties and independent requests without recency or an extra provider call',()=>{
  const cases=[
    ['发票导出再加日期筛选','a'],['登录改版也要深色主题','b'],
    ['发票导出有没有 CSV 格式？','a'],['FIN-128 的进度如何','a'],
    ['深入调研一下上面提到的 citrus notebook 和 Maple Mail','c'],
    ['是不是参照 Citrus Notebok 更合适，有没有其他方案','c'],
    ['continue with AUTH-7','b'],['also check login.ts','b'],
    ['继续刚才的任务','choose'],['再把这个做完','choose'],['FIN-128 和 AUTH-7 一起看','choose'],
    ['把发票导出和登录改版也加进去','choose'],['改成绿色','choose'],
    ['新任务 继续发票导出','new'],['另起一个任务，看看 FIN-128','new'],
    ['独立核对发票导出，再加风险','new'],['开会安排','new'],['整理发票导出','new'],
    ['AUTH-70 再加进度','new'],['Burst-7','new'],['今天几点开会？','new'],['','new'],
  ] as const;
  for(const [input,want] of cases)for(const candidates of [all,[...all].reverse()]){
    const expected=want==='new'||want==='choose'?{kind:want}:{kind:'continue',id:want};
    expect(planWork(input,candidates),input).toEqual(expected);
    expect(web(input,candidates),input).toEqual(expected);
  }
});
it('keeps titles, ticket keys, and ambiguous instructions scoped to the supplied candidates',()=>{
  expect(planWork('继续',[invoice])).toEqual({kind:'continue',id:'a'});
  expect(planWork('继续上次的音频处理',[invoice])).toEqual({kind:'choose'});
  expect(planWork('再加日期筛选',[invoice])).toEqual({kind:'continue',id:'a'});
  expect(planWork('继续刚才的',[])).toEqual({kind:'new'});
  expect(planWork('发票导出再加日期筛选',[invoice,{...invoice,id:'z'}])).toEqual({kind:'choose'});
  expect(planWork('继续处理 FIN-128',[invoice,{...invoice,id:'z'}])).toEqual({kind:'choose'});
  expect(planWork('继续处理 FIN-128 更多'.repeat(400),[invoice])).toEqual({kind:'continue',id:'a'});
  expect(planWork('Burst-1',[{id:'a',text:'Burst-0'}])).toEqual({kind:'new'});
  expect(planWork('Synthetic burst 1',[{id:'a',text:'Synthetic burst 0'}])).toEqual({kind:'new'});
});

it('a topic suggestion never authorizes a different user, thread, child, launch or closed run',()=>{
  const scope={tenant:'t',actor:'a',workspace:'w',id:'task',approvalId:'grant'};
  const task={tenant:'t',actor:'a',id:'task',driverId:'local-acp',channel:'web',installation:'runtime',thread:'direct',
    state:'running',externalId:'writer',cancelPending:0,approval:{id:'grant',state:'approved',actionDigest:'fixed'}};
  const node={tenant:'t',owner:'a',workspace:'w',id:'task',rootId:'task',parentId:null,mode:'direct',depth:0,active:true};
  expect(webContinuationTarget(scope,task,node)).toEqual({kind:'attached',runId:'writer'});
  for(const state of ['queued','submitting'])expect(webContinuationTarget(scope,
    {...task,state,externalId:null},{...node,active:false})).toEqual({kind:'waiting',approvalId:'grant'});
  for(const key of Object.keys(scope))expect(webContinuationTarget({...scope,[key]:'other'},task,node)).toBeUndefined();
  for(const key of ['tenant','owner','workspace','id','rootId','parentId','mode'])expect(webContinuationTarget(scope,task,{...node,[key]:'other'})).toBeUndefined();
  for(const key of ['tenant','actor','id','driverId','channel','installation','thread','state'])
    expect(webContinuationTarget(scope,{...task,[key]:'other'},node)).toBeUndefined();
  for(const changed of [{cancelPending:1},{externalId:null},{approval:null},{state:'succeeded'},
    {approval:{...task.approval,state:'pending'}}])expect(webContinuationTarget(scope,{...task,...changed},node)).toBeUndefined();
  expect(webContinuationTarget(scope,task,{...node,active:false})).toBeUndefined();
});
