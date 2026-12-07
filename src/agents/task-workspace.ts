import { execFile } from 'node:child_process';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute, sep } from 'node:path';
import { promisify } from 'node:util';
import type { Task } from '../core/contracts.ts';

const run = promisify(execFile);
const gitEnv = { PATH:process.env.PATH, GIT_CONFIG_GLOBAL:'/dev/null', GIT_CONFIG_NOSYSTEM:'1', GIT_TERMINAL_PROMPT:'0' };

function inside(base:string,target:string) {
  const rel = relative(base,target);
  return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+sep));
}

export const taskPrompt = (task:Task) =>
  '请仅在当前任务工作区内执行普通软件开发任务。不要提交、推送、发布或读取无关凭据。请说明修改和实际运行过的测试。\n\n'+task.prompt;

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
