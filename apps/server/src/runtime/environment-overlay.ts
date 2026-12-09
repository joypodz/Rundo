import {dirname,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {SQLiteConnectionUrl,type RuntimeEnvironment} from '@rundo/protocol/runtime-environment';
import {LocalStartupFailure} from './startup-error.ts';

/** Canonical environment values overlay only deployment settings, never owner or Agent fields. */
export function applyRuntimeEnvironment(input:unknown,env:RuntimeEnvironment){
  if(!input||typeof input!=='object'||Array.isArray(input))throw new LocalStartupFailure('CONFIG_FIELDS');
  return {...input,...(env.home===undefined?{}:{directory:env.home}),...(env.port===undefined?{}:{port:env.port})};
}

export function localDatabasePath(url:string|undefined,directory:string){
  if(url===undefined)return;
  if(!SQLiteConnectionUrl.safeParse(url).success)throw new LocalStartupFailure('DATABASE_CONFIG');
  const file=fileURLToPath(url);
  // A writable database cannot replace the owner token, config, or a different workspace.
  if(dirname(file)!==directory||!['.sqlite','.sqlite3','.db'].includes(extname(file)))
    throw new LocalStartupFailure('DATABASE_CONFIG');
  return file;
}
