import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
const threadId=randomUUID(),turnId=randomUUID();
let phase='init';
for await(const line of createInterface({input:process.stdin})){
  const frame=JSON.parse(line);
  assert.equal('jsonrpc' in frame,false);
  if(phase==='init'){
    assert.equal(frame.method,'initialize');
    send({id:frame.id,result:{platformFamily:'fixture',platformOs:'fixture',userAgent:'rundo-fixture'}});
    phase='initialized';
  }else if(phase==='initialized'){
    assert.equal(frame.method,'initialized');phase='thread';
  }else if(phase==='thread'){
    assert.equal(frame.method,'thread/start');
    const {cwd}=frame.params;
    assert.deepEqual(frame.params,{cwd,ephemeral:true,approvalPolicy:'never',sandbox:'read-only'});
    send({id:frame.id,result:{cwd,thread:{id:threadId,cwd,ephemeral:true,path:null},
      approvalPolicy:'never',sandbox:{type:'readOnly',networkAccess:false}}});
    phase='turn';
  }else if(phase==='turn'){
    assert.equal(frame.method,'turn/start');
    assert.equal(frame.params.threadId,threadId);
    assert.equal(frame.params.approvalPolicy,'never');
    assert.deepEqual(frame.params.sandboxPolicy,{type:'readOnly',networkAccess:false});
    assert.deepEqual(frame.params.input,[{type:'text',text:'only a synthetic fixture',text_elements:[]}]);
    send({id:frame.id,result:{turn:{id:turnId,status:'inProgress'}}});
    send({method:'turn/completed',params:{threadId,turn:{id:randomUUID(),status:'failed'}}});
    phase='status';
  }else if(phase==='status'){
    assert.equal(frame.method,'thread/turns/list');
    assert.deepEqual(frame.params,{threadId,limit:3,sortDirection:'desc',itemsView:'notLoaded'});
    send({id:frame.id,result:{data:[{id:turnId,status:'inProgress'}],nextCursor:null}});
    phase='interrupt';
  }else{
    assert.equal(frame.method,'turn/interrupt');
    assert.deepEqual(frame.params,{threadId,turnId});
    send({id:frame.id,result:{}});
    send({method:'turn/completed',params:{threadId,turn:{id:turnId,status:'interrupted',items:['fixture private text']}}});
    break;
  }
}
