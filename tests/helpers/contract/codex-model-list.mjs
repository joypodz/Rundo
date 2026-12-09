import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';

const io=createInterface({input:process.stdin}),scenario=process.argv[2];
let phase=0,pages=0,finished=false;
const send=(id,result)=>process.stdout.write(JSON.stringify({id,result})+'\n');
const starter={id:'model-a',model:'vendor/model-a',displayName:'Model A',hidden:false,isDefault:true,
  supportedReasoningEfforts:[{reasoningEffort:'balanced',description:'private fixture explanation'},
    {reasoningEffort:'deep_future',description:'another ignored field'}],
  defaultReasoningEffort:'balanced',availabilityNux:{private:'do not project'},futureMetadata:'private fixture token'};
const other={...starter,id:'model-b',model:'model-b',displayName:'Model B',isDefault:false,
  supportedReasoningEfforts:[],defaultReasoningEffort:'none'};
for await(const line of io){
  const frame=JSON.parse(line);
  assert.equal(Object.hasOwn(frame,'jsonrpc'),false);
  if(phase++===0){
    assert.equal(frame.method,'initialize');
    send(frame.id,{userAgent:'fixture',platformFamily:'unix',platformOs:'linux'});
    continue;
  }
  if(phase===2){
    assert.equal(frame.method,'initialized');assert.equal(Object.hasOwn(frame,'id'),false);
    continue;
  }
  assert.equal(frame.method,'model/list');
  assert.deepEqual(frame.params,{limit:12,includeHidden:false,...(pages?{cursor:'page-'+pages}:{})});
  pages++;
  if(scenario==='unsupported'){
    process.stdout.write(JSON.stringify({id:frame.id,error:{code:-32601,message:'private fixture message'}})+'\n');
    finished=true;break;
  }
  if(scenario==='empty'){send(frame.id,{data:[],nextCursor:null});finished=true;break;}
  if(scenario==='bad-effort'){
    send(frame.id,{data:[{...starter,defaultReasoningEffort:'not_advertised'}],nextCursor:null});
    finished=true;break;
  }
  if(scenario==='ambiguous-default'){
    send(frame.id,{data:[starter,{...other,isDefault:true}],nextCursor:null});
    finished=true;break;
  }
  if(scenario==='oversized'){
    send(frame.id,{data:Array(13).fill(starter),nextCursor:null});finished=true;break;
  }
  if(scenario==='capped'){
    send(frame.id,{data:[],nextCursor:'page-'+pages});
    if(pages===8){finished=true;break;}
    continue;
  }
  if(pages===1){send(frame.id,{data:[starter],nextCursor:'page-1'});continue;}
  if(scenario==='repeat-cursor')send(frame.id,{data:[],nextCursor:'page-1'});
  else if(scenario==='duplicate-conflict')send(frame.id,{data:[{...starter,model:'different'}],nextCursor:null});
  else {
    assert.equal(scenario,'available');
    send(frame.id,{data:[starter,other,{id:'hidden-fixture',hidden:true}],nextCursor:null});
  }
  finished=true;break;
}
assert.equal(finished,true);
io.close();
process.stdin.destroy();
