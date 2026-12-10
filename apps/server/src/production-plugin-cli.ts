import {inspectPluginInventory} from './runtime/plugin-inventory.ts';

if(process.argv[2]==='--verify-channel'){
  const {verifyChannel}=await import('./runtime/channel-preflight.ts');
  const verdict=await verifyChannel(process.argv.slice(3),process.env,process.stdin);
  console.log(verdict);
  if(verdict!=='pass')process.exitCode=1;
}else if(process.argv.length!==3||process.argv[2]!=='--inspect-trusted'){
  console.error('用法：node apps/server/src/production-plugin-cli.ts --inspect-trusted | --verify-channel <插件:渠道> <SHA256>');
  process.exitCode=1;
}else{
  try{
    // Inspection executes configured trusted code, but only reports registration names.
    const registry=await inspectPluginInventory();
    console.log(JSON.stringify({apiVersion:1,registrations:registry.list()}));
  }catch{
    console.error('无法加载可信扩展；请检查版本、声明和目录权限。');
    process.exitCode=1;
  }
}
