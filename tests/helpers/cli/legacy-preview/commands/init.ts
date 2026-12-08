import { createInterface } from 'node:readline/promises';
import { initLocalPreview, previewDataDir } from '../../../../../packages/protocol/src/local-preview.ts';
import { doctorOffline } from './doctor.ts';
import { prepareWorkspace, registerPreparedWorkspace } from './workspace.ts';

type Ask = (question: string) => Promise<string | undefined>;
const quote = (value: string) => JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
  char => '\\u{' + char.codePointAt(0)!.toString(16) + '}');

// No filesystem writes before an explicit yes. Detection never executes a candidate.
export async function guidedInit(ask: Ask, show: (line: string) => void,
  cwd = process.cwd(), env = process.env) {
  const before = await doctorOffline(env);
  const found = before.detected.filter(item => item.found).map(item => item.name);
  show('离线探测到的 Agent 命令：' + (found.join('、') || '无') + '（不会启动或注册）');
  const target = await ask('登记哪个工作目录？输入路径（. 表示当前目录；留空推荐跳过）：');
  if (target === undefined) return false;
  let plan: Awaited<ReturnType<typeof prepareWorkspace>> | undefined;
  if (target.trim()) {
    const alias = await ask('工作区别名？[project]：');
    if (alias === undefined) return false;
    try { plan = await prepareWorkspace(alias.trim() || 'project', target.trim(), cwd, env); }
    catch (error) {
      if (error instanceof Error && 'code' in error) throw Error('无法读取所选工作目录。');
      throw error;
    }
    show('将登记工作区 ' + plan.name + '：' + quote(plan.root) + '（受限检查和读取，不授权写入或执行）');
  } else show('不登记工作区。');
  show('本地私有配置位置：' + quote(previewDataDir(env)));
  const confirmation = await ask('确认写入本地配置？[y/N]：');
  if (!/^(?:y|yes|是)$/i.test(confirmation?.trim() ?? '')) return false;
  try {
    await initLocalPreview(env);
    if (plan) await registerPreparedWorkspace(plan, true);
  } catch (error) {
    if (error instanceof Error && 'code' in error) throw Error('无法写入本地配置或登记所选工作区。');
    throw error;
  }
  const doctor = await doctorOffline(env);
  show('离线体检：Node ' + doctor.nodeMajor + '，本地凭据' +
    (doctor.localCredentials === 'ready' ? '就绪' : '未就绪') + '。');
  return true;
}

export async function runInteractiveInit() {
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw Error('交互初始化需要终端；脚本请使用 init 或 init --workspace <name> <directory>。');
  const prompt = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const cancelled = new AbortController();
  prompt.once('close', () => cancelled.abort());
  prompt.on('SIGINT', () => prompt.close());
  try {
    const complete = await guidedInit(async question => {
      if (cancelled.signal.aborted) return undefined;
      try { return await prompt.question(question, { signal: cancelled.signal }); }
      catch (error) { if (cancelled.signal.aborted) return undefined; throw error; }
    }, line => console.log(line));
    if (!complete) console.log('已取消，未写入配置。');
  } finally { prompt.close(); }
}
