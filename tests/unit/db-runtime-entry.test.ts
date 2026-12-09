import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {expect,it} from 'vitest';

it('makes the default database entry independent of the legacy rehearsal ledger',async()=>{
  const server=createRequire(new URL('../../apps/server/package.json',import.meta.url));
  const entry=server.resolve('@rundo/db');
  expect(entry).toMatch(/runtime\/index\.ts$/);
  expect(()=>server.resolve('@rundo/db/preview')).toThrow(/not defined by/);
  const runtime=await import(pathToFileURL(entry).href) as Record<string,unknown>;
  expect(Object.keys(runtime).sort()).toEqual(['SqliteRuntimeArtifacts','SqliteRuntimeFollowups','SqliteRuntimeLedger']);
});
