import {z} from 'zod';

const control=/[\u0000-\u001f\u007f]/;
const loopbackHosts=new Set(['localhost','127.0.0.1','[::1]']);
const redisLoopbackHosts=new Set(['127.0.0.1','[::1]']);

function absoluteDirectory(value:string){
  if(value.length>4096||control.test(value))return false;
  // Match local filesystem paths only. Enrollment separately checks physical paths and ownership.
  const windows=/^[A-Za-z]:\\/.test(value);
  const parts=windows?value.slice(3).split('\\'):value.startsWith('/')?value.slice(1).split('/'):[];
  return parts.length>0&&(!windows||!value.includes('/'))&&parts.every(part=>part!==''&&part!=='.'&&part!=='..'
    &&(!windows||!/[<>:"|?*]|[ .]$/.test(part)));
}

function connectionUrl(value:string, prefix:RegExp){
  if(value.length>2048||/\s|\\/.test(value)||!prefix.test(value)||value.includes('#'))return;
  try{
    const url=new URL(value);
    // WHATWG parsing is forgiving about invalid percent escapes; connection clients may not be.
    if(control.test(decodeURIComponent(value)))return;
    return url;
  }catch{return;}
}

export const PostgresConnectionUrl=z.string().refine(value=>{
  const url=connectionUrl(value,/^postgres(?:ql)?:\/\/[^/]/);
  if(!url?.hostname)return false;
  // pg accepts query options that can override the validated host or TLS settings.
  const modes=url.searchParams.getAll('sslmode');
  if([...url.searchParams.keys()].some(key=>key!=='sslmode')||modes.length>1)return false;
  return loopbackHosts.has(url.hostname)
    ?modes.length===0||modes.every(mode=>mode==='disable'||mode==='verify-full')
    :modes[0]==='verify-full';
},'需要本机 PostgreSQL 地址，远程地址必须使用 sslmode=verify-full');

export const RedisConnectionUrl=z.string().refine(value=>{
  const url=connectionUrl(value,/^rediss?:\/\/[^/]/);
  return Boolean(url?.hostname&&!value.includes('?')&&/^(?:\/[0-9]{0,3})?$/.test(url.pathname)
    &&(url.protocol==='rediss:'||redisLoopbackHosts.has(url.hostname)));
},'需要本机 Redis 地址，远程地址必须使用 rediss://');

export const SQLiteConnectionUrl=z.string().refine(value=>{
  // SQLite remains zero-config. If overridden, address a local persistent file, not a host or URI options.
  const url=connectionUrl(value,/^file:\/\/\/[^/]/);
  if(!url||url.host||value.includes('?')||/%2f|%5c/i.test(value))return false;
  const originalPath=decodeURIComponent(value.slice('file://'.length));
  const localPath=/^\/[A-Za-z]:\//.test(originalPath)?originalPath.slice(1).replaceAll('/','\\'):originalPath;
  return absoluteDirectory(localPath)&&originalPath===decodeURIComponent(url.pathname);
},'需要本机 SQLite 文件绝对地址（file:///…）');

const directory=z.string().refine(absoluteDirectory,'需要规范的本机绝对目录');
const port=z.string().regex(/^[1-9][0-9]{0,4}$/,'需要 1 到 65535 的整数')
  .transform(Number).pipe(z.number().int().max(65535));
const databaseUrl=z.string().refine(value=>PostgresConnectionUrl.safeParse(value).success||
  SQLiteConnectionUrl.safeParse(value).success,'需要有效的 PostgreSQL 地址或本机 SQLite 文件地址');

export const RuntimeEnvironmentSchema=z.object({
  RUNDO_HOME:directory.optional(),
  RUNDO_PORT:port.optional(),
  RUNDO_DB_URL:databaseUrl.optional(),
  RUNDO_REDIS_URL:RedisConnectionUrl.optional(),
  RUNDO_PLUGINS_DIR:directory.optional(),
}).transform(env=>Object.freeze({
  home:env.RUNDO_HOME,
  port:env.RUNDO_PORT,
  dbUrl:env.RUNDO_DB_URL,
  redisUrl:env.RUNDO_REDIS_URL,
  pluginsDir:env.RUNDO_PLUGINS_DIR,
}));

export type RuntimeEnvironment=z.output<typeof RuntimeEnvironmentSchema>;
type EnvironmentValues=Readonly<Record<string,string|undefined>>;

/** Read only runtime variables; never echo input values (database URLs can contain credentials). */
export function parseRuntimeEnvironment(env:EnvironmentValues):RuntimeEnvironment{
  const redisUrl=env.RUNDO_REDIS_URL;
  const legacyRedisUrl=env.REDIS_URL;
  if(redisUrl!==undefined&&legacyRedisUrl!==undefined&&redisUrl!==legacyRedisUrl)
    throw Error('运行配置冲突：RUNDO_REDIS_URL 与 REDIS_URL');
  const result=RuntimeEnvironmentSchema.safeParse({
    RUNDO_HOME:env.RUNDO_HOME,
    RUNDO_PORT:env.RUNDO_PORT,
    RUNDO_DB_URL:env.RUNDO_DB_URL,
    RUNDO_REDIS_URL:redisUrl??legacyRedisUrl,
    RUNDO_PLUGINS_DIR:env.RUNDO_PLUGINS_DIR,
  });
  if(!result.success)throw Error('运行配置无效：'+
    result.error.issues.map(issue=>issue.path[0]).join('、'));
  return result.data;
}
