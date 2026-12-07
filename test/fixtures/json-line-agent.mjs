import {createInterface} from 'node:readline';
const io=createInterface({input:process.stdin});
for await(const line of io){
  const msg=JSON.parse(line);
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
