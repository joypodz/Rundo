import {createHash,timingSafeEqual} from 'node:crypto';
import {z} from '../../../../apps/server/test-dependencies.ts';
import {MockArtifact} from '../../../../apps/server/test-dependencies.ts';

const boundedText=z.string().max(4096).refine(v=>v.isWellFormed()&&!/[\x00-\x08\x0b-\x1f\x7f]/.test(v));
const hex=z.string().regex(/^[a-f0-9]{64}$/);
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const candidate=z.strictObject({
  requestId:z.uuid(),target:z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,50}\.(txt|md|ts|json)$/),
  before:boundedText,after:boundedText,baseDigest:hex,
});

const selection=z.strictObject({digest:hex,blocks:z.array(z.number().int().min(0).max(127)).min(1).max(128)});
export const MockDiffPlan=candidate.extend({selection:selection.optional()});

function fragments(input:z.infer<typeof candidate>){
  const rows=(value:string)=>value.match(/[^\n]*\n|[^\n]+$/g)??[];
  const a=rows(input.before),b=rows(input.after);
  if(a.length>128||b.length>128)return null;
  const lcs=Array.from({length:a.length+1},()=>new Uint16Array(b.length+1));
  for(let i=a.length-1;i>=0;i--)for(let j=b.length-1;j>=0;j--)
    lcs[i]![j]=a[i]===b[j]?1+lcs[i+1]![j+1]!:Math.max(lcs[i+1]![j]!,lcs[i]![j+1]!);
  const parts:{start:number;old:string;next:string;changed:boolean}[]=[];
  for(let i=0,j=0;i<a.length||j<b.length;){
    const start=i;
    if(i<a.length&&j<b.length&&a[i]===b[j]){
      const old=a[i++]!;j++;parts.push({start,old,next:old,changed:false});continue;
    }
    let old='',next='';
    while(i<a.length||j<b.length){
      if(i<a.length&&j<b.length&&a[i]===b[j])break;
      if(i<a.length&&(j===b.length||lcs[i+1]![j]!>=lcs[i]![j+1]!))old+=a[i++]!;
      else next+=b[j++]!;
    }
    parts.push({start,old,next,changed:true});
  }
  return {parts,digest:sha(JSON.stringify([input.target,input.before,input.after]))};
}
export function inspectMockDiff(raw:unknown){
  const input=candidate.parse(raw);
  if(sha(input.before)!==input.baseDigest)return undefined;
  const model=fragments(input);
  if(!model)return null;
  return {digest:model.digest,blocks:model.parts.filter(p=>p.changed).map((p,index)=>({
    index,line:p.start+1,before:p.old,after:p.next,
  }))};
}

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
  let after=input.after;
  if(input.selection){
    const model=fragments(input),indexes=new Set(input.selection.blocks);
    if(!model||model.digest!==input.selection.digest||indexes.size!==input.selection.blocks.length)return undefined;
    let index=0;
    after=model.parts.map(part=>part.changed&&indexes.delete(index++)?part.next:part.old).join('');
    if(indexes.size!==0)return undefined;
    after=boundedText.parse(after);
  }
  if(input.before===after)return null;
  const old=lines(input.before),next=lines(after);
  const text=[
    '--- a/'+input.target,'+++ b/'+input.target,
    '@@ -'+(old.rows.length?'1':'0')+','+old.rows.length+' +'+(next.rows.length?'1':'0')+','+next.rows.length+' @@',
    ...describe('-',old),...describe('+',next),'',
  ].join('\n');
  const artifact=MockArtifact.parse({requestId:input.requestId,name:input.target.split('.')[0]+'.diff',text});
  return {artifact,nextDigest:sha(after)};
}
