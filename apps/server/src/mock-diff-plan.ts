import {createHash,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {MockArtifact} from '@rundo/protocol';

const text=z.string().max(4096).refine(v=>v.isWellFormed()&&!/[\x00-\x08\x0b-\x1f\x7f]/.test(v));
export const MockDiffPlan=z.strictObject({
  requestId:z.uuid(),target:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,50}\.(txt|md|ts|json)$/),
  before:text,after:text,baseDigest:z.string().regex(/^[a-f0-9]{64}$/),
});

function lines(value:string){
  if(value==='')return {rows:[],ends:true};
  const ends=value.endsWith('\n'),rows=value.split('\n');
  if(ends)rows.pop();
  return {rows,ends};
}
const describe=(prefix:string,part:ReturnType<typeof lines>)=>part.rows.flatMap((line,i)=>
  !part.ends&&i===part.rows.length-1?[prefix+line,'\\ No newline at end of file']:[prefix+line]);

/** Generate a private preview from two supplied texts, never from a workspace or by invoking a command. */
export function planMockDiff(raw:unknown){
  const input=MockDiffPlan.parse(raw);
  const before=createHash('sha256').update(input.before).digest();
  if(!timingSafeEqual(before,Buffer.from(input.baseDigest,'hex')))return undefined;
  if(input.before===input.after)return null;
  const old=lines(input.before),next=lines(input.after);
  const text=[
    '--- a/'+input.target,'+++ b/'+input.target,
    '@@ -'+(old.rows.length?'1':'0')+','+old.rows.length+' +'+(next.rows.length?'1':'0')+','+next.rows.length+' @@',
    ...describe('-',old),...describe('+',next),'',
  ].join('\n');
  const artifact=MockArtifact.parse({requestId:input.requestId,name:input.target.split('.')[0]+'.diff',text});
  return {artifact,nextDigest:createHash('sha256').update(input.after).digest('hex')};
}
