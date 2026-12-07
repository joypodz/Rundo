import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { Executor } from '../core/contracts.ts';
import { codexEnv } from './codex-env.ts';
import { taskCheckout, taskPrompt } from './task-workspace.ts';

export function codexExecutor(repo:string, stateDir:string, binary='codex'):Executor {
  return {
    capabilities:{cancellation:true,interactiveApproval:false,resume:false},
    async run(task,{signal,onSession}) {
      const {tree,deliver}=await taskCheckout(repo,stateDir,task.id,signal);

      let summary = '';
      let diagnostic = '';
      const inspect = (message:string) => {
        if (/read-only file system|\bEROFS\b/i.test(message)) diagnostic = 'Codex 启动失败：运行环境的文件系统是只读的。';
        else if (!diagnostic && /app-server socket directory.*0700/i.test(message)) diagnostic = 'Codex 启动失败：云端沙箱无法使用所需的私有套接字目录。';
        else if (!diagnostic && /not logged in|missing bearer|unauthorized|invalid api key/i.test(message)) diagnostic = 'Codex 未获有效授权。请通过受支持的方式配置执行环境的登录。';
      };
      const args = ['-a','never','exec','--json','--ignore-user-config','--sandbox','workspace-write','-c','sandbox_workspace_write.network_access=false','-'];
      const childEnv = codexEnv();
      await new Promise<void>((ok,fail) => {
        const child = spawn(binary,args,{cwd:tree,env:childEnv,stdio:['pipe','pipe','pipe'],detached:true});
        let killTimer: ReturnType<typeof setTimeout> | undefined;
        let failed = false;
        const stop = () => {
          if (!child.pid || killTimer) return;
          try { process.kill(-child.pid,'SIGTERM'); } catch {}
          killTimer = setTimeout(() => { try { process.kill(-child.pid!,'SIGKILL'); } catch {} },1000);
          killTimer.unref();
        };
        const lines = createInterface({input:child.stdout});
        let callbackError:unknown;
        lines.on('line',line => {
          if (line.length > (2<<20)) return;
          let event;
          try { event = JSON.parse(line); } catch { return; }
          try {
            if (event.type === 'thread.started' && typeof event.thread_id === 'string') onSession(event.thread_id.slice(0,256));
            if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') summary = event.item.text.slice(0,24000);
            if (event.type === 'turn.failed') failed = true;
            if (event.type === 'error' || event.type === 'turn.failed') inspect(
              [event.message,event.error?.message].filter(x=>typeof x==='string').join(' ')
            );
          } catch (e) { callbackError = e; stop(); }
        });
        // Classify known failures; never store or display raw logs or credentials.
        let tail = '';
        child.stderr.on('data',chunk => {
          const text = tail + chunk.toString();
          inspect(text);
          tail = text.slice(-128);
        });
        child.stdin.on('error',()=>{});
        child.once('error',error => fail(error));
        child.once('close',(code) => {
          lines.close();
          if (killTimer && child.pid) { try { process.kill(-child.pid,'SIGKILL'); } catch {} clearTimeout(killTimer); }
          signal.removeEventListener('abort',stop);
          if (callbackError) fail(callbackError);
          else if (signal.aborted) fail(signal.reason);
          else if (code !== 0 || failed) fail(new Error(diagnostic || 'Codex 任务未完成。请检查本机 Codex 登录、版本及任务工作目录。'));
          else if (!summary) fail(new Error('Codex 未返回最终回复'));
          else ok();
        });
        signal.addEventListener('abort',stop,{once:true});
        if (signal.aborted) stop();
        child.stdin.end(taskPrompt(task));
      });
      return deliver(summary);
    }
  };
}
