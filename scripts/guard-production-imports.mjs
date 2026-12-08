import {registerHooks} from 'node:module';
import {realpathSync} from 'node:fs';
import {isAbsolute,relative,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

// A verification preload, not a production dependency or an Agent sandbox.
const root=realpathSync(fileURLToPath(new URL('..',import.meta.url)));
const legacy=new Set(['packages/db/src/index.ts','packages/db/src/schema.ts']);
const testSegment=/(?:^|[_.-])(?:mock|preview)(?:[_.-]|$)/i;
registerHooks({
  resolve(specifier,context,next){
    const result=next(specifier,context);
    if(!result.url.startsWith('file:'))return result;
    const resolved=fileURLToPath(result.url);
    const logical=relative(root,resolved);
    if(!logical||logical==='..'||logical.startsWith('..'+sep)||isAbsolute(logical))return result;
    // Node normally resolves real paths already; also fence a repository symlink in custom launch configurations.
    const physical=relative(root,realpathSync(resolved));
    for(const name of new Set([logical,physical])){
      const segments=name.split(sep);
      if(name==='..'||name.startsWith('..'+sep)||isAbsolute(name)||segments.includes('node_modules'))continue;
      if(segments.some(part=>part==='test'||part==='tests'||testSegment.test(part))||legacy.has(segments.join('/'))){
        // Fail the verification even if an optional production import catches its own error.
        process.exitCode=1;
        const error=new Error('RUNDO_PRODUCTION_IMPORT_GUARD: '+segments.join('/'));
        error.code='RUNDO_PRODUCTION_IMPORT_GUARD';
        throw error;
      }
    }
    return result;
  },
});
