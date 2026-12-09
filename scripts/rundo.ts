// The repository entry point composes independent apps; they never import each other.
import {initLocalPreview} from '../tests/helpers/protocol/local-preview.ts';
import {readPostgresSteeringFlag,readStorageConfig} from '../tests/helpers/server/postgres-preview-config.ts';

try{
  const [, ,command,scope,...extra]=process.argv;
  if(command!=='up'){
    await import('../tests/helpers/cli/legacy-preview/main.ts');
  }else{
    if(scope!=='--local'||extra.length!==0)throw new Error('用法：pnpm rundo up --local');
    readPostgresSteeringFlag(readStorageConfig().kind);
    if(process.env.RUNDO_PREVIEW_TOKEN===undefined)await initLocalPreview();
    // This repository launcher is the explicit development preview, not the distributable CLI.
    await import('../tests/helpers/server/preview-entry.ts');
  }
}catch(error){
  console.error(error instanceof Error?error.message:'Rundo 启动失败');
  process.exitCode=1;
}
