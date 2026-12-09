import {loginBundledCodex} from '../apps/cli/src/commands/codex-login.ts';

const args=process.argv.slice(2);
try{
  const status=args.length===1&&args[0]==='--status';
  if(args.length&&!status)throw Error('用法：npm run codex:login [-- --status]');
  process.exitCode=await loginBundledCodex(status);
}catch(error){
  process.exitCode=1;
  console.error(error instanceof Error?error.message:'Codex 登录未确认。');
}
