import { randomUUID } from 'node:crypto';
import { agentCommand } from './commands/agent.ts';

const usage = 'pnpm rundo doctor | submit <text> | status <task-id> | trace <task-id> [after] | cancel <task-id> | agent create <name> | agent validate [file]';

async function main([command, value, ...extra]: string[]) {
  if (command === 'agent') {
    try {
      console.log(JSON.stringify(await agentCommand(value === undefined ? [] : [value, ...extra])));
    } catch (error) {
      // Validation errors must not print the manifest, its command, or its endpoint.
      const message = error instanceof Error && 'issues' in error
        ? 'Agent 清单或名称不符合规范'
        : error instanceof Error && 'code' in error
          ? '无法读写 Agent 清单（创建时不会覆盖现有文件）'
          : error instanceof Error ? error.message : 'Agent 清单操作失败';
      console.error(message);
      process.exitCode = 1;
    }
    return;
  }

  const port = Number(process.env.PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('无效端口');
  const origin = 'http://127.0.0.1:' + port;

  if (command === 'doctor') {
    const response = await fetch(origin + '/health', { signal: AbortSignal.timeout(5000) });
    if (!response.ok) process.exitCode = 1;
    console.log(await response.text());
  } else if (command === 'submit' || command === 'status' || command === 'trace' || command === 'cancel') {
    const token = process.env.RUNDO_PREVIEW_TOKEN;
    if (!token || !value) throw new Error('缺少本地预览令牌或参数');
    const submit = command === 'submit';
    const trace = command === 'trace';
    if (trace && extra.length > 1) throw new Error('用法：trace <task-id> [after]');
    const suffix = command === 'cancel' ? '/cancel' :
      trace ? '/trace?after=' + encodeURIComponent(extra[0] ?? '0') : '';
    const path = submit ? '/v1/tasks' : '/v1/tasks/' + encodeURIComponent(value) + suffix;
    const response = await fetch(origin + path, {
      method: command === 'status' || trace ? 'GET' : 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: submit ? JSON.stringify({
        channel: 'cli', installation: 'preview', thread: 'terminal', messageId: randomUUID(), text: [value, ...extra].join(' '),
      }) : undefined,
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) process.exitCode = 1;
    console.log(await response.text());
  } else {
    console.log(usage);
  }
}

await main(process.argv.slice(2));
