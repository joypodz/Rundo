import {execFile} from 'node:child_process';
import {readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {describe,it} from 'vitest';

const run=promisify(execFile);
const cwd=fileURLToPath(new URL('../../packages/db',import.meta.url));
const files=readdirSync(new URL('../../packages/db/test/',import.meta.url))
  .filter(file=>file.endsWith('.test.ts')).sort();
if(!files.length)throw Error('No database contracts discovered in packages/db/test/');

// Serialize files so native SQLite and PGlite do not compete for memory. Each file
// already has its own Node process; a second runner process is unnecessary.
describe('native database contracts',{concurrent:false},()=>{
  for(const file of files){
    // The runtime file creates a fresh PGlite instance for each of 27 independent cases.
    // Give that file more aggregate headroom without relaxing the per-case timeout.
    const timeout=file==='postgres-runtime.test.ts'?90_000:60_000;
    it(file,async()=>{
      try{
        await run(process.execPath,[
          '--test','--experimental-test-isolation=none','--test-timeout=30000','test/'+file,
        ],{cwd,timeout});
      }catch(cause){
        const error=cause as Error & {killed?:boolean;stdout?:string;stderr?:string};
        const reason=error.killed?'timed out after '+timeout+' ms':error.message;
        throw Error([file+': '+reason,error.stdout,error.stderr].filter(Boolean).join('\n'),{cause});
      }
    },timeout+5_000);
  }
});
