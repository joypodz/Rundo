import {createInterface} from 'node:readline';
const io=createInterface({input:process.stdin});
let initialize=false;
for await(const line of io){
  const frame=JSON.parse(line);
  if(Object.hasOwn(frame,'jsonrpc')){process.exitCode=1;break;}
  if(frame.method==='initialize'&&!initialize){
    const caps=frame.params?.capabilities;
    if(caps?.experimentalApi!==false||caps?.requestAttestation!==false){process.exitCode=1;break;}
    initialize=true;
    const result={userAgent:'fixture',codexHome:'/fake/private',platformFamily:'unix',platformOs:'linux'};
    process.stdout.write(JSON.stringify({id:frame.id,result})+'\n');
  }else if(initialize&&frame.method==='initialized'&&!Object.hasOwn(frame,'id')){
    initialize=false;
    break;
  }else{process.exitCode=1;break;}
}
if(initialize)process.exitCode=1;

io.close();
process.stdin.destroy();
