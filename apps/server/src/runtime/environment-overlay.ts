import {dirname,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {SQLiteConnectionUrl,type RuntimeEnvironment} from '@rundo/protocol/runtime-environment';

/** Canonical environment values overlay only deployment settings, never owner or Agent fields. */
export function applyRuntimeEnvironment(input:unknown,env:RuntimeEnvironment){
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error('运行配置格式无效');
  return {...input,...(env.home===undefined?{}:{directory:env.home}),...(env.port===undefined?{}:{port:env.port})};
}

export function localDatabasePath(url:string|undefined,directory:string){
  if(url===undefined)return;
  if(!SQLiteConnectionUrl.safeParse(url).success)throw Error('本机入口要求 SQLite 地址；PostgreSQL 请使用对应入口。');
  const file=fileURLToPath(url);
  // A writable database cannot replace the owner token, config, or a different workspace.
  if(dirname(file)!==directory||!['.sqlite','.sqlite3','.db'].includes(extname(file)))
    throw Error('SQLite 地址必须位于运行端私有目录，且为数据库文件。');
  return file;
}
