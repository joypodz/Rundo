import { setTimeout as sleep } from 'node:timers/promises';
import type { Executor } from './contracts.ts';

export const scenarios = ['success','slow','failure','timeout','approval'] as const;
export type Scenario = typeof scenarios[number];
export const mockName = (scenario:Scenario) => scenario==='success'?'demo':'demo-'+scenario;
export const isScenario=(value:unknown):value is Scenario=>typeof value==='string' && (scenarios as readonly string[]).includes(value);
export const scenarioFor=(name:string):Scenario|undefined=>scenarios.find(s=>mockName(s)===name);
export function mockSummary(prompt:string,count:number) {
  return '演示任务：'+prompt+(count?'（模拟执行已读取 '+count+' 条任务跟进）':'');
}
export function mockExecutor(scenario:Scenario, nominalMs=1200):Executor {
  const wait=scenario==='slow'?Math.max(10000,nominalMs):scenario==='timeout'?5000:nominalMs;
  return {
    capabilities:{cancellation:true,interactiveApproval:false,resume:false,followups:true},
    timeoutMs:scenario==='timeout'?1500:undefined,
    async run(task,{signal,readFollowups}) {
      await sleep(wait,undefined,{signal});
      if(scenario==='failure')throw new Error('模拟执行器报告失败，未生成交付物。');
      const count=readFollowups?.().length ?? 0;
      return {summary:mockSummary(task.prompt,count),verification:'仅模拟执行，无代码变更或测试。'};
    }
  };
}
