import {readStorageConfig} from '../tests/helpers/server/postgres-preview-config.ts';

const usage='用法：node scripts/postgres-observer.ts --local-read-only';
const args=process.argv.slice(2);
if(args.length===1&&args[0]==='--help')console.log(usage);
else if(args.length!==1||args[0]!=='--local-read-only'){console.error(usage);process.exitCode=1;}
else{
  try{
    const storage=readStorageConfig();
    if(storage.kind!=='postgres')throw Error('只读观察仅支持显式配置的 PostgreSQL。');
    const token=process.env.RUNDO_POSTGRES_OBSERVER_TOKEN??'';
    if(process.env.RUNDO_PREVIEW_TOKEN===token&&token)throw Error('观察令牌不能复用写入预览令牌。');
    const {startPostgresObserver}=await import('../tests/helpers/server/postgres-observer.ts');
    await startPostgresObserver(storage,Number(process.env.PORT??8790),token);
  }catch(error){console.error(error instanceof Error?error.message:'只读观察未启动。');process.exitCode=1;}
}
