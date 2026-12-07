import { execFile, spawn } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import type { Executor, Task } from './contracts.ts';
const run = promisify(execFile);
const gitEnv = { PATH:process.env.PATH, GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_NOSYSTEM:'1', GIT_TERMINAL_PROMPT:'0' };

function inside(base:string,target:string) {
  const rel = relative(base,target);
  return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+sep));
}

export const taskPrompt = (task:Task) =>
  '请仅在当前任务工作区内执行普通软件开发任务。不要提交、推送、发布或读取无关凭据。请说明修改和实际运行过的测试。\n\n'+task.prompt;

export const codexEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => [
  'PATH','HOME','USER','LANG','LC_ALL','TERM','TMPDIR','CODEX_HOME','OPENAI_API_KEY','CODEX_API_KEY'
].includes(k)));

export async function taskCheckout(repo:string,stateDir:string,taskId:string,signal:AbortSignal) {
      const source = await realpath(resolve(repo));
      const state = await realpath(resolve(stateDir));
      if (inside(source,state) || inside(state,source)) throw new Error('RUNDO_DATA_DIR 和项目目录不能互相包含');
      const git = (args:string[],cwd?:string) => run('git',args,{cwd,env:gitEnv,signal,maxBuffer:2<<20});
      const head = (await git(['rev-parse','--verify','HEAD'],source)).stdout.trim();
      const root = join(state,'work',taskId);
      await mkdir(join(state,'work'),{recursive:true,mode:0o700});
      await mkdir(root,{mode:0o700}); // never overwrite a prior attempt
      const tree = join(root,'checkout');
      await git(['-c','core.hooksPath=/dev/null','clone','--no-local','--no-checkout','--no-tags','--',source,tree]);
      await git(['-c','core.hooksPath=/dev/null','checkout','--detach',head],tree);
      await git(['remote','remove','origin'],tree);
      signal.throwIfAborted();

  return {tree,async deliver(summary:string){
      const status = (await git(['status','--short'],tree)).stdout;
      // Include new files by staging intent only in the disposable clone.
      await git(['-c','core.hooksPath=/dev/null','add','-N','--','.'],tree);
      const diff = (await git(['diff','--no-ext-diff','--no-textconv','--binary',head,'--'],tree)).stdout;
      await writeFile(join(root,'changes.patch'),diff,{mode:0o600});
      return {summary,status:status.slice(0,12000),artifact:join(root,'changes.patch'),
        verification:'已从独立工作区提取 Git diff；Agent 自述的测试未由 Rundo 独立复跑。'};
  }};
}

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
