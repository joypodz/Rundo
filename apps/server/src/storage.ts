export type StorageConfig={kind:'sqlite'}|{kind:'postgres';url:string;schema:string};

export function readStorageConfig(env:NodeJS.ProcessEnv=process.env):StorageConfig{
  const selected=env.RUNDO_STORAGE_BACKEND??'sqlite';
  if(selected==='sqlite')return {kind:'sqlite'};
  if(selected!=='postgres')throw new Error('RUNDO_STORAGE_BACKEND 必须是 sqlite 或 postgres');
  const fallback='不会改用 SQLite';
  const schema=env.RUNDO_POSTGRES_SCHEMA;
  if(!schema||!/^rundo_[a-z0-9_]{1,39}$/.test(schema))throw Error('PostgreSQL 预览要求 rundo_ 前缀的独立 schema，'+fallback);
  const url=env.RUNDO_POSTGRES_URL;
  try{
    const parsed=new URL(url??'');
    if(parsed.protocol!=='postgresql:'||parsed.hostname!=='127.0.0.1'||!parsed.port||
       !parsed.username||!parsed.password||!/^\/[a-zA-Z0-9_]{1,63}$/.test(parsed.pathname)||parsed.search||parsed.hash)
      throw Error();
  }catch{throw Error('PostgreSQL 预览要求显式认证的 127.0.0.1 连接，'+fallback);}
  return {kind:'postgres',url:url!,schema};
}

export function readPostgresSteeringFlag(kind:StorageConfig['kind'],env:NodeJS.ProcessEnv=process.env){
  const flag=env.RUNDO_MOCK_PG_STEERING;
  if(flag!==undefined&&flag!=='0'&&flag!=='1')throw Error('RUNDO_MOCK_PG_STEERING 必须为 0 或 1');
  if(flag==='1'&&kind!=='postgres')throw Error('RUNDO_MOCK_PG_STEERING 仅用于可选 PostgreSQL 预览');
  return flag==='1';
}

export function readPostgresScheduleSnapshotFlag(kind:StorageConfig['kind'],env:NodeJS.ProcessEnv=process.env){
  const flag=env.RUNDO_MOCK_PG_SCHEDULE_SNAPSHOTS;
  if(flag!==undefined&&flag!=='0'&&flag!=='1')throw Error('RUNDO_MOCK_PG_SCHEDULE_SNAPSHOTS 必须为 0 或 1');
  if(flag==='1'&&kind!=='postgres')throw Error('RUNDO_MOCK_PG_SCHEDULE_SNAPSHOTS 仅用于可选 PostgreSQL 预览');
  return flag==='1';
}
