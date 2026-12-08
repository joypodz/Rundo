// Fixed synthetic peer; accepts initialize only. Never starts a tool or reads a workspace.
import {createInterface} from 'node:readline';

const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
for await(const line of lines){
  if(line.length>4096){process.exitCode=1;break;}
  let input;
  try{input=JSON.parse(line);}catch{process.exitCode=1;break;}
  if(!input||input.jsonrpc!=='2.0'||!Number.isSafeInteger(input.id)||
     input.method!=='initialize'||input.params?.protocolVersion!==2){
    process.exitCode=1;
    break;
  }
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:input.id,result:{protocolVersion:2,agentCapabilities:{}}})+'\n');
}
lines.close();
