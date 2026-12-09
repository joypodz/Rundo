import {appendFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
const [scenario,log]=process.argv.slice(2);
for await(const line of createInterface({input:process.stdin})){
  const msg=JSON.parse(line);
  appendFileSync(log,msg.method+'\n');
  if(msg.method==='initialize'){
    const auth=scenario==='no_status'?{}:{auth:{status:{}}};
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{
      protocolVersion:scenario==='wrong_version'?1:2,info:{name:'synthetic-peer',version:'0.0.1'},capabilities:{session:{},...auth},authMethods:[],
    }})+'\n');
  }else if(msg.method==='auth/status'&&scenario!=='no_status'){
    if(scenario==='error'){
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'private diagnostic'}})+'\n');
      continue;
    }
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:msg.id,result:{
      state:scenario,accounts:[{label:'private-account@example.invalid'}],_meta:{debug:'synthetic private detail'},
    }})+'\n');
  }else process.exitCode=7;
}
