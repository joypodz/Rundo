import { constants } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AgentManifest, AgentName } from '@rundo/protocol';

const filename = 'rundo-agent.json';
const maxBytes = 16 * 1024;

async function readManifest(file: string) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) throw new Error('清单必须是普通文件');
    const buffer = Buffer.alloc(maxBytes + 1);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await handle.read(buffer, used, buffer.length - used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used > maxBytes) throw new Error('清单不能超过 16 KiB');
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, used))) as unknown;
    } catch {
      throw new Error('清单必须是有效的 UTF-8 JSON');
    }
  } finally {
    await handle.close();
  }
}

export async function agentCommand(args: string[], cwd = process.cwd()) {
  const [command, value, ...extra] = args;
  if (extra.length > 0) throw new Error('用法：agent create <name> | agent validate [file]');
  if (command === 'create') {
    const name = AgentName.parse(value);
    const manifest = AgentManifest.parse({
      name, displayName: name, version: '0.1.0', driver: 'acp', runtime: 'local',
      entry: 'your-agent --acp', capabilities: { tags: [], supportsSteer: false, costTier: 'low' },
    });
    // Exclusive creation protects the user's existing manifest, including when commands race.
    await writeFile(resolve(cwd, filename), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return { created: filename, name };
  }
  if (command === 'validate') {
    const manifest = AgentManifest.parse(await readManifest(resolve(cwd, value ?? filename)));
    // Do not echo commands, endpoints, or environment variables in CLI output.
    return { name: manifest.name, driver: manifest.driver, runtime: manifest.runtime, capabilities: manifest.capabilities };
  }
  throw new Error('用法：agent create <name> | agent validate [file]');
}
