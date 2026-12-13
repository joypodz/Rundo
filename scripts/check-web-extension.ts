import {open} from 'node:fs/promises';
import {webExtensionV1,webManifestProblem} from '../packages/protocol/src/web-extension.ts';

/** Check local JSON using the same strict contract as the owner API. No imports
 * from the package being checked. Never echo fields or content on errors. */
async function check(path:string){
  const file=await open(path,'r');
  try{
    const info=await file.stat();
    if(!info.isFile()||info.size>65_536)throw Error();
    const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.readFile());
    const result=webExtensionV1.safeParse(JSON.parse(text));
    if(!result.success){
      for(const issue of result.error.issues.slice(0,10)){
        const {field,reason}=webManifestProblem(issue);
        console.error('%s (%s) %s',field,issue.code,reason);
      }
      process.exitCode=1;
      return;
    }
    const value=result.data;
    console.log(JSON.stringify({id:value.id,version:value.version,actions:value.actions.length,
      bytes:Buffer.byteLength(JSON.stringify(value))}));
  }finally{await file.close();}
}
if(process.argv.length!==3){
  console.error('用法  node scripts/check-web-extension.ts <清单.json> | --schema');
  process.exitCode=2;
}else if(process.argv[2]==='--schema'){
  // Editor guidance only. Cross-field refinements and byte limits remain
  // authoritative in the runtime contract above.
  console.log(JSON.stringify(webExtensionV1.toJSONSchema({target:'draft-7'}),null,2));
}else{
  await check(process.argv[2]!).catch(()=>{
    console.error('需要可读取的 UTF-8 JSON 文件，文件上限为 64 KiB。');
    process.exitCode=1;
  });
}
