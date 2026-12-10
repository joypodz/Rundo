import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {describe,expect,it} from 'vitest';

const run=promisify(execFile);
const proof=fileURLToPath(new URL('../../scripts/proof-browser-entries.mjs',import.meta.url));
const verify=fileURLToPath(new URL('../../scripts/verify-clean-preview.sh',import.meta.url));

describe('browser release gate fails closed',()=>{
  it('does not silently download a browser or run only one entry',async()=>{
    await expect(run(process.execPath,[proof])).rejects.toThrow('--browser-sha256');
    await expect(run(process.execPath,[proof,'--dev'])).rejects.toThrow('--playwright-root');
  });
  it('rejects partial tool declarations before archiving or installing packages',async()=>{
    const result=await run('bash',[verify,'--playwright-root','/test/tools']).catch(e=>e);
    expect(result.code).toBe(2);expect(result.stderr).toContain('Usage:');expect(result.stdout).toBe('');
  });
  it('requires explicit browser verification for release jobs, even if no browser inputs were supplied',async()=>{
    const result=await run('bash',[verify,'--release']).catch(e=>e);
    expect(result.code).toBe(2);expect(result.stderr).toContain('requires all three');expect(result.stdout).toBe('');
  });
  it.skipIf(process.platform!=='linux'||process.getuid?.()===0)('rejects a wrong browser digest before loading even the local Playwright package',async()=>{
    const {realpath}=await import('node:fs/promises');
    const bin=await realpath(process.execPath);
    await expect(run(process.execPath,[proof,'--playwright-root','/tmp','--browser',bin,'--browser-sha256','0'.repeat(64)]))
      .rejects.toThrow('Chromium SHA-256');
  });
});
