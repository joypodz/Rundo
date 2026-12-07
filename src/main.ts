import { mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Store } from './storage/sqlite-store.ts';
import { localChannel, localRoute, inbox } from './channels/local.ts';
import { runOne } from './core/worker.ts';
import { codexExecutor } from './agents/codex-cli.ts';
import { demoExecutor, mockExecutor } from './agents/mock.ts';
import { mockName, scenarios } from './config/demo-scenarios.ts';
import { codexAppExecutor } from './agents/codex-app.ts';
import { qoderExecutor } from './agents/qoder-acp.ts';
import { routeKey, type Executor } from './core/contracts.ts';

async function main() {
  const [command,...args] = process.argv.slice(2);
  if (!command || command === 'help' || command === '--help') {
    console.log('Rundo: submit "任务" | status <ID> | cancel <ID> | inbox | worker [--once]');
    return;
  }
  process.umask(0o077);
  const dir = resolve(process.env.RUNDO_DATA_DIR || '.rundo');
  await mkdir(dir,{recursive:true,mode:0o700});
  const store = new Store(join(dir,'rundo.sqlite'));
  const repo = process.env.RUNDO_REPO;
  const nominal = Number(process.env.RUNDO_DEMO_MS || 1200);
  const executors = new Map<string,Executor>(scenarios.slice(1).map(s=>[mockName(s),mockExecutor(s,Number.isFinite(nominal)?Math.max(100,Math.min(15000,nominal)):1200)]));
  executors.set('demo',demoExecutor);
  if (repo) {
    executors.set('codex',codexExecutor(repo,dir,process.env.RUNDO_CODEX_BIN));
    executors.set('codex-app-server',codexAppExecutor(repo,dir,process.env.RUNDO_CODEX_BIN));
    executors.set('qoder',qoderExecutor(repo,dir,process.env.RUNDO_QODER_BIN,process.env.RUNDO_QODER_ISOLATED==='1'));
  }
  const owned = (id:string) => {
    const task = store.get(id);
    if (!task || task.route !== routeKey(localRoute)) throw new Error('没有找到此会话的任务');
    return task;
  };
  try {
    if (command === 'submit') {
      const executor = process.env.RUNDO_EXECUTOR || 'demo';
      if (!executors.has(executor)) throw new Error('执行器未启用；真实 Codex 需要设置 RUNDO_REPO');
      const item = store.submit(localChannel.normalize({messageId:process.env.RUNDO_EVENT_ID || randomUUID(),text:args.join(' ')}),executor);
      console.log(JSON.stringify({id:item.task.id,state:item.task.state,duplicate:item.duplicate}));
    } else if (command === 'status') {
      const {id,state,executor,session,result,error,cancel_requested} = owned(args[0] || '');
      console.log(JSON.stringify({id,state,executor,session,result:result?JSON.parse(result):null,error,cancelRequested:!!cancel_requested},null,2));
    } else if (command === 'cancel') {
      const task = owned(args[0] || '');
      const cancelled = store.cancel(task.id,task.route)!;
      console.log(JSON.stringify({id:task.id,state:cancelled.state,cancelRequested:!!cancelled.cancel_requested}));
    } else if (command === 'inbox') await inbox(store);
    else if (command === 'worker') {
      if (args[0] === '--once') await runOne(store,executors);
      else {
        let stopping = false;
        const stop = () => { stopping = true; };
        process.on('SIGINT',stop); process.on('SIGTERM',stop);
        try { while (!stopping) { if (!(await runOne(store,executors))) await sleep(250); } }
        finally { process.off('SIGINT',stop); process.off('SIGTERM',stop); }
      }
    } else throw new Error('未知命令，请运行 help');
  } finally { store.close(); }
}
main().catch(e => { console.error(e instanceof Error ? e.message : '执行失败'); process.exitCode = 1; });
