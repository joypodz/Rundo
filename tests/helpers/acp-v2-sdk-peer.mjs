import {createInterface} from 'node:readline';

const mode=process.argv[2],lines=createInterface({input:process.stdin,crlfDelay:Infinity});
let init;
const send=frame=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n');
const reply=id=>send({id,result:{
  protocolVersion:mode==='legacy'?1:2,info:{name:'fixture',version:'0.0.1'},capabilities:{},
}});
for await(const line of lines){
  if(line.length>4096){process.exitCode=1;break;}
  const req=JSON.parse(line);
  if(mode==='permission'&&req.id==='fixture-reverse'){
    if(req.result?.outcome?.outcome!=='cancelled'){process.exitCode=1;break;}
    reply(init);
    continue;
  }
  if(req.jsonrpc!=='2.0'||req.method!=='initialize'||req.params?.protocolVersion!==2||
     req.params?.info?.name!=='rundo'||process.env.OPENAI_API_KEY!==undefined){
    process.exitCode=1;
    break;
  }
  if(mode==='stall')continue;
  if(mode==='permission'){
    init=req.id;
    send({id:'fixture-reverse',method:'session/request_permission',params:{sessionId:'fixture-session',
      title:'Synthetic permission request',options:[{optionId:'fixture-allow',name:'Fixture',kind:'allow_once'}]}});
  }else reply(req.id);
}
