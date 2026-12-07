import { setTimeout as sleep } from 'node:timers/promises';
import type { Executor } from '../core/contracts.ts';

import type { Scenario } from '../config/demo-scenarios.ts';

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

export const demoExecutor: Executor = {
  capabilities:{cancellation:true,interactiveApproval:false,resume:false,followups:true},
  async run(task,{signal,readFollowups}) {
    const ms=Number(process.env.RUNDO_DEMO_MS || 1200);
    await sleep(Number.isFinite(ms) ? Math.max(100,Math.min(15000,ms)) : 1200,undefined,{signal});
    return {summary:mockSummary(task.prompt,readFollowups?.().length??0),verification:'仅模拟执行，无代码变更或测试。'};
  }
};
