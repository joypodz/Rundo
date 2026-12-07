import { setTimeout as sleep } from 'node:timers/promises';
import type { Executor } from './contracts.ts';
import type { Store } from './store.ts';
import { mockSummary } from './mock.ts';

export async function runOne(store: Store, executors: Map<string,Executor>, timeoutMs = 900000) {
  const lease = 15000;
  store.recover();
  const task = store.claim(lease);
  if (!task) return false;
  const token = task.token!;
  const executor = executors.get(task.executor);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(new Error('执行超时，请核对任务工作目录')),Math.min(timeoutMs,executor?.timeoutMs ?? timeoutMs));
  const watch = setInterval(() => {
    try {
      if (!store.heartbeat(task.id,token,lease)) controller.abort(new Error('Worker 租约失效'));
      else if (store.get(task.id)?.cancel_requested) controller.abort(new Error('用户请求取消'));
    } catch { controller.abort(new Error('无法确认 Worker 租约')); }
  },500);
  try {
    if (!executor) throw new Error('执行器未启用');
    const seenFollowups=new Set<string>();
    const readFollowups=executor.capabilities.followups?()=>{
      const updates=store.readFollowups(task.id,token);
      for(const update of updates) seenFollowups.add(update.eventId);
      return updates;
    }:undefined;
    const result = await executor.run(task,{signal:controller.signal,onSession:(id) => store.session(task.id,token,id),readFollowups});
    if (controller.signal.aborted) throw controller.signal.reason;
    store.finish(task.id,token,'succeeded',result,null,seenFollowups);
  } catch (error) {
    const cause = controller.signal.aborted ? controller.signal.reason : error;
    store.finish(task.id,token,'failed',null,cause instanceof Error ? cause.message.slice(0,300) : '执行失败');
  } finally {
    clearInterval(watch); clearTimeout(timeout);
  }
  return true;
}
export const demoExecutor: Executor = {
  capabilities:{cancellation:true,interactiveApproval:false,resume:false,followups:true},
  async run(task,{signal,readFollowups}) {
    const ms=Number(process.env.RUNDO_DEMO_MS || 1200);
    await sleep(Number.isFinite(ms) ? Math.max(100,Math.min(15000,ms)) : 1200,undefined,{signal});
    return {summary:mockSummary(task.prompt,readFollowups?.().length??0),verification:'仅模拟执行，无代码变更或测试。'};
  }
};
