import {createInterface} from 'node:readline';
const io=createInterface({input:process.stdin});
for await(const line of io){
  const msg=JSON.parse(line);
  if(msg.method==='initialize'){
    const claims=msg.params?.clientCapabilities;
    if(claims?.terminal!==false||claims?.fs?.readTextFile!==false||claims?.fs?.writeTextFile!==false){
      process.exitCode=1;break;
    }
    const protocolVersion=process.argv.includes('--unsupported')?2:1;
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{
      protocolVersion,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}},
      authMethods:[{id:'fixture-login',name:'Mock login'}],
    }})+'\n');
    continue;
  }
  if(msg.method==='fixture/silent')continue;
  if(msg.method==='fixture/reverse'){
    process.stdout.write('{"jsonrpc":"2.0","method":"session/request_permission","id":9}\n');
    continue;
  }
  const reply=JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{echo:msg.params.value}})+'\n';
  process.stdout.write(reply.slice(0,7));
  await new Promise(resolve=>setTimeout(resolve,5));
  process.stdout.write(reply.slice(7));
}
