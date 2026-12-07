/** This preview only links SQLite. A requested backend is never silently substituted. */
export function requireSqlitePreview(env:NodeJS.ProcessEnv=process.env){
  const selected=env.RUNDO_STORAGE_BACKEND??'sqlite';
  if(selected==='postgres')throw new Error('此预览尚未启用 PostgreSQL，不会改用 SQLite');
  if(selected!=='sqlite')throw new Error('RUNDO_STORAGE_BACKEND 必须是 sqlite 或 postgres');
  return 'sqlite' as const;
}
