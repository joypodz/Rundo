import {createHash,timingSafeEqual} from 'node:crypto';
import {z} from '../../../../apps/server/test-dependencies.ts';

const safeText=(v:string)=>v.isWellFormed()&&!/[\x00-\x08\x0b-\x1f\x7f]/.test(v);
export const MockDiffApply=z.strictObject({
  before:z.string().max(4096).refine(safeText),baseDigest:z.string().regex(/^[a-f0-9]{64}$/),
});
const leaf='([a-zA-Z0-9][a-zA-Z0-9_-]{0,50}\\.(?:txt|md|ts|json))';
const from=new RegExp('^--- a/'+leaf+'$'),to=new RegExp('^\\+\\+\\+ b/'+leaf+'$');
const marker='\\ No newline at end of file';

function consume(lines:readonly string[],offset:number,count:number,prefix:string){
  const selected:string[]=[];
  let ends=true;
  for(let i=0;i<count;i++){
    const line=lines[offset++];
    if(typeof line!=='string'||line[0]!==prefix)return undefined;
    selected.push(line.slice(1));
    if(lines[offset]===marker){
      if(i!==count-1)return undefined;
      ends=false;offset++;
    }
  }
  return {offset,value:selected.join('\n')+(count>0&&ends?'\n':'')};
}

/** Interpret only our bounded full-replacement preview format, in memory.
 * This deliberately has no path traversal, filesystem write or general patch engine. */
export function applyMockTextDiff(diff:string,raw:unknown){
  const input=MockDiffApply.parse(raw);
  if(Buffer.byteLength(diff)>16384||!safeText(diff))return;
  const supplied=createHash('sha256').update(input.before).digest();
  if(!timingSafeEqual(supplied,Buffer.from(input.baseDigest,'hex')))return;
  const rows=diff.split('\n'),a=from.exec(rows[0]??''),b=to.exec(rows[1]??'');
  const hunk=/^@@ -([01]),([0-9]{1,4}) \+([01]),([0-9]{1,4}) @@$/.exec(rows[2]??'');
  if(!a||!b||a[1]!==b[1]||!hunk)return;
  const old=Number(hunk[2]),next=Number(hunk[4]);
  if((hunk[1]==='0')!==(old===0)||(hunk[3]==='0')!==(next===0)||old+next>4096)return;
  const removed=consume(rows,3,old,'-');
  if(!removed||removed.value!==input.before)return;
  const added=consume(rows,removed.offset,next,'+');
  if(!added||added.offset!==rows.length-1||rows[added.offset]!==''||added.value.length>4096||added.value===input.before)return;
  return {text:added.value,resultDigest:createHash('sha256').update(added.value).digest('hex'),
    scope:'memory-only' as const,filesWritten:false as const,mockOnly:true as const};
}
