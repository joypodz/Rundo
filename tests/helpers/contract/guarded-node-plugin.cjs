'use strict';
const {readFileSync,writeFileSync}=require('node:fs');
const {spawnSync}=require('node:child_process');
const {createConnection}=require('node:net');
const {createInterface}=require('node:readline');

const denied=fn=>{
  try{const result=fn();return result?.error?.code==='ERR_ACCESS_DENIED';}
  catch(error){return error?.code==='ERR_ACCESS_DENIED';}
};
const networkDenied=port=>new Promise(resolve=>{
  const socket=createConnection({host:'127.0.0.1',port});
  const timer=setTimeout(()=>{socket.destroy();resolve(false);},500);
  const finish=result=>{clearTimeout(timer);socket.destroy();resolve(result);};
  socket.once('connect',()=>finish(false));
  socket.once('error',error=>finish(['ECONNREFUSED','ENETUNREACH','EHOSTUNREACH','ERR_ACCESS_DENIED'].includes(error.code)));
});

async function run(){
  for await(const line of createInterface({input:process.stdin})){
    const frame=JSON.parse(line);
    if(frame.method==='fixture/crash'){process.exit(71);}
    if(frame.method!=='fixture/check')process.exit(72);
    const {readable,privateFile,port}=frame.params;
    const result={
      readGranted:readFileSync(readable,'utf8')==='known synthetic data',
      readDenied:denied(()=>readFileSync(privateFile)),
      writeDenied:denied(()=>writeFileSync(readable,'synthetic overwrite')),
      childDenied:denied(()=>spawnSync(process.execPath,['-e','process.exit(0)'])),
      networkDenied:await networkDenied(port),
      cleanEnvironment:!Object.hasOwn(process.env,'PROOF_PARENT_ONLY')&&!Object.hasOwn(process.env,'OPENAI_API_KEY'),
    };
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:frame.id,result})+'\n');
  }
}
run().catch(()=>{process.exitCode=73;});
