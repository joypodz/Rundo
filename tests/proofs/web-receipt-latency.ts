import assert from 'node:assert/strict';
import {parseArgs} from 'node:util';
import {withWebReceiptLab} from '../helpers/web-receipt-lab.ts';

const {values}=parseArgs({options:{samples:{type:'string',default:'50'},warmup:{type:'string',default:'5'}}});
function count(s:string,max:number,min:number){
  const v=Number(s);if(!Number.isInteger(v)||v<min||v>max)throw Error('invalid sample size');return v;
}
const samples=count(values.samples!,1000,1),warmup=count(values.warmup!,100,0);
const results=await withWebReceiptLab(async lab=>{
  async function measure(status:'registered'|'no_executor',targetMs:number){
    const times:number[]=[];
    for(let i=-warmup;i<samples;i++){
      const {receipt,elapsedMs}=await lab.submit();
      assert.equal(receipt.task.state,'queued');assert.equal(receipt.executionAvailability,status);
      if(i>=0)times.push(elapsedMs);
    }
    times.sort((a,b)=>a-b);
    const percentile=(fraction:number)=>Math.round(times[Math.ceil(fraction*times.length)-1]!*100)/100;
    return {samples:times.length,warmup,targetMs,p50Ms:percentile(.50),p95Ms:percentile(.95),maxMs:percentile(1),
      atOrAboveTarget:times.filter(t=>t>=targetMs).length};
  }
  await lab.blockWorker();const busy=await measure('registered',150);assert.ok(lab.workerStillBlocked());await lab.releaseWorker();
  await lab.revokeLastNodeAndBlockProbe();const noExecutor=await measure('no_executor',200);
  assert.ok(lab.probeStillBlocked());assert.equal(lab.binds.length,1);await lab.releaseProbe();
  return {busyWorker:busy,noLocalExecutor:noExecutor};
});
console.log(JSON.stringify({scope:'warm sequential loopback HTTP, file SQLite, complete authenticated Web submission receipt; not browser paint, remote IM/network, PostgreSQL or cluster SLA',
  runtime:process.version,platform:process.platform,arch:process.arch,...results},null,2));
