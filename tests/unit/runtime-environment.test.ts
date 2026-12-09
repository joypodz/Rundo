import {describe,expect,it} from 'vitest';
import {
  parseRuntimeEnvironment,
  PostgresConnectionUrl,
  RedisConnectionUrl,
  SQLiteConnectionUrl,
} from '../../packages/protocol/src/config/environment.ts';

describe('runtime environment',()=>{
  it('leaves zero-configuration defaults to the application, ignoring unrelated variables',()=>{
    expect(parseRuntimeEnvironment({PATH:'/bin',RUNDO_DAEMON_RUNTIME_PORT:'invalid'})).toEqual({
      home:undefined,port:undefined,dbUrl:undefined,redisUrl:undefined,pluginsDir:undefined,
    });
  });
  it('parses canonical runtime settings without disclosing credentials',()=>{
    const env={
      RUNDO_HOME:'/srv/rundo profile',RUNDO_PORT:'65535',
      RUNDO_DB_URL:'postgresql://user:password@db.example.invalid/rundo?sslmode=verify-full',
      RUNDO_REDIS_URL:'rediss://user:password@redis.example.invalid/1',
      RUNDO_PLUGINS_DIR:'/srv/rundo/site-plugins',
    };
    expect(parseRuntimeEnvironment(env)).toEqual({
      home:env.RUNDO_HOME,port:65535,dbUrl:env.RUNDO_DB_URL,redisUrl:env.RUNDO_REDIS_URL,pluginsDir:env.RUNDO_PLUGINS_DIR,
    });
    expect(()=>parseRuntimeEnvironment({...env,RUNDO_DB_URL:env.RUNDO_DB_URL.replace('verify-full','disable')}))
      .toThrow(/^运行配置无效：RUNDO_DB_URL$/);
  });
  it.each(['','0','080','-80','80.0','80 ','1e4','65536'])('rejects non-canonical port %j',RUNDO_PORT=>{
    expect(()=>parseRuntimeEnvironment({RUNDO_PORT})).toThrow('RUNDO_PORT');
  });
  it.each(['','relative','/','/srv/../tmp','/srv//rundo','/tmp/rundo\n','C:\\temp\\..\\rundo'])(
    'rejects invalid local paths %j',dir=>{
      expect(()=>parseRuntimeEnvironment({RUNDO_HOME:dir,RUNDO_PLUGINS_DIR:dir}))
        .toThrow(/^运行配置无效：RUNDO_HOME、RUNDO_PLUGINS_DIR$/);
    });
  it('permits local Windows drive paths',()=>{
    expect(parseRuntimeEnvironment({RUNDO_HOME:'C:\\Users\\Test User\\.rundo'}).home)
      .toBe('C:\\Users\\Test User\\.rundo');
  });
  it('accepts matching legacy Redis settings but rejects conflicts before startup',()=>{
    const url='redis://127.0.0.1:6379/0';
    expect(parseRuntimeEnvironment({REDIS_URL:url}).redisUrl).toBe(url);
    expect(parseRuntimeEnvironment({REDIS_URL:url,RUNDO_REDIS_URL:url}).redisUrl).toBe(url);
    expect(()=>parseRuntimeEnvironment({REDIS_URL:url,RUNDO_REDIS_URL:'rediss://another.example.invalid'}))
      .toThrow(/^运行配置冲突：RUNDO_REDIS_URL 与 REDIS_URL$/);
  });
});

describe('connection URL validation',()=>{
  it.each(['file:///var/lib/rundo/app.db','file:///C:/Rundo%20Data/runtime.db'])('accepts local SQLite %j',url=>{
    expect(SQLiteConnectionUrl.safeParse(url).success).toBe(true);
    expect(parseRuntimeEnvironment({RUNDO_DB_URL:url}).dbUrl).toBe(url);
  });
  it.each(['file:relative.db','file://server/db','file:///tmp/%2e%2e/data.db','file:///tmp/%2fdata.db',
    'file:///tmp/db?mode=memory','file:///tmp/db#unsafe','file:///tmp/', 'file:///tmp/%00data.db'])(
    'rejects unsafe SQLite %j',url=>expect(SQLiteConnectionUrl.safeParse(url).success).toBe(false));
  it.each(['postgres://127.0.0.1:5432/rundo','postgres://[::1]/rundo',
    'postgres://host.example.invalid/rundo?sslmode=verify-full'])(
    'accepts local or verified PostgreSQL %j',url=>expect(PostgresConnectionUrl.safeParse(url).success).toBe(true));
  it.each(['postgres://host.example.invalid/rundo','postgres://localhost/rundo?host=remote.invalid',
    'postgres://host.example.invalid/rundo?sslmode=verify-full&sslmode=disable',
    'postgres://host.example.invalid/rundo?sslmode=verify-full&ssl=false',
    'postgres://host.example.invalid/rundo?sslmode=verify-full&sslcert=/sensitive/cert',
    'postgres://user:%00@localhost/rundo','postgres://user:%ZZ@localhost/rundo'])(
    'rejects insecure or invalid PostgreSQL %j',url=>expect(PostgresConnectionUrl.safeParse(url).success).toBe(false));
  it.each(['redis://127.0.0.1/0','redis://[::1]/1','rediss://redis.example.invalid/15'])(
    'accepts local or TLS Redis %j',url=>expect(RedisConnectionUrl.safeParse(url).success).toBe(true));
  it.each(['redis://redis.example.invalid','rediss://redis.example.invalid?tls=false',
    'rediss://redis.example.invalid/path','rediss://redis.example.invalid/#fragment','rediss:///missing-host'])(
    'rejects insecure or invalid Redis %j',url=>expect(RedisConnectionUrl.safeParse(url).success).toBe(false));
});
