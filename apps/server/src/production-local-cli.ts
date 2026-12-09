import {runLocalWebCommand} from './runtime/local-command.ts';

const [option,path,...rest]=process.argv.slice(2);
if((option!=='--config'&&option!=='--plugin-config')||!path||rest.length){
  console.error('用法：node apps/server/src/production-local-cli.ts < --config | --plugin-config > <私有配置的物理绝对路径>');
  process.exitCode=1;
}else await runLocalWebCommand({kind:option==='--config'?'registered':'plugin',path});
