import {createHash} from 'node:crypto';

type EditLine=Readonly<{kind:'context'|'add'|'remove';text:string}>;
type Hunk=Readonly<{id:string;oldStart:number;oldCount:number;newStart:number;newCount:number;lines:readonly EditLine[]}>;
type Patch=Readonly<{path:string;patchSha256:string;hunks:readonly Hunk[]}>;
const maxBytes=16_384;
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const invalid=()=>Error('无法核对这份局部变更');
const textLines=(text:string)=>{
  if(Buffer.byteLength(text)>maxBytes||/[\r\u0000]/u.test(text)||Buffer.from(text).toString('utf8')!==text||
    (text.length>0&&!text.endsWith('\n')))throw invalid();
  return text.length>0?text.slice(0,-1).split('\n'):[];
};
const safePath=(path:string)=>path.length<=240&&path.split('/').every(segment=>
  /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(segment)&&!segment.endsWith('.')&&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:[.]|$)/i.test(segment));
const index=(start:number,count:number)=>count?start-1:start;

/** Only canonical, single-existing-file text modifications. No modes, renames, creates or binary changes. */
export function parseArtifactDiff(diff:string):Patch{
  const rows=textLines(diff),patchSha256=digest(diff);
  let cursor=0;
  const gitHeader=rows[0]?.startsWith('diff --git ')?rows[cursor++]:undefined;
  if(gitHeader&&/^index [a-f0-9]{7,64}\.\.[a-f0-9]{7,64}(?: 100644)?$/.test(rows[cursor]??''))cursor++;
  const old=rows[cursor++]?.match(/^--- a\/(.+)$/),next=rows[cursor++]?.match(/^\+\+\+ b\/(.+)$/);
  if(!old||!next||old[1]!==next[1]||!safePath(old[1]!)||
    (gitHeader!==undefined&&gitHeader!=='diff --git a/'+old[1]+' b/'+old[1]))throw invalid();
  const hunks:Hunk[]=[];
  let oldEnd=0,newEnd=0,offset=0;
  while(cursor<rows.length){
    const header=rows[cursor++]!.match(/^@@ -(0|[1-9][0-9]{0,4})(?:,(0|[1-9][0-9]{0,4}))? \+(0|[1-9][0-9]{0,4})(?:,(0|[1-9][0-9]{0,4}))? @@(?: .*)?$/);
    if(!header||hunks.length>=32)throw invalid();
    const oldStart=Number(header[1]),oldCount=Number(header[2]??1);
    const newStart=Number(header[3]),newCount=Number(header[4]??1);
    const from=index(oldStart,oldCount),to=index(newStart,newCount);
    if(from<oldEnd||to<newEnd||from+offset!==to||oldCount+newCount===0)throw invalid();
    let seenOld=0,seenNew=0,edits=0;
    const lines:EditLine[]=[];
    while(seenOld<oldCount||seenNew<newCount){
      const row=rows[cursor++];
      if(row===undefined)throw invalid();
      const kind=row[0]===' '?'context':row[0]==='+'?'add':row[0]==='-'?'remove':undefined;
      if(!kind)throw invalid();
      if(kind!=='add')seenOld++;
      if(kind!=='remove')seenNew++;
      if(seenOld>oldCount||seenNew>newCount)throw invalid();
      if(kind!=='context')edits++;
      lines.push({kind,text:row.slice(1)});
    }
    if(!edits)throw invalid();
    const id=digest(JSON.stringify([patchSha256,hunks.length,oldStart,oldCount,newStart,newCount]));
    hunks.push({id,oldStart,oldCount,newStart,newCount,lines});
    oldEnd=from+oldCount;newEnd=to+newCount;offset+=newCount-oldCount;
  }
  if(!hunks.length)throw invalid();
  return {path:old[1]!,patchSha256,hunks};
}

/** Derives a candidate snapshot only. No shell command, path resolution, or file mutation. */
export function previewArtifactDiff(diff:string,base:string,selected:readonly string[]){
  const patch=parseArtifactDiff(diff),source=textLines(base);
  const ids=new Set(selected);
  if(!ids.size||ids.size!==selected.length||ids.size>patch.hunks.length||
    selected.some(id=>!patch.hunks.some(hunk=>hunk.id===id)))throw invalid();
  const content:string[]=[],applied:string[]=[];
  let pos=0;
  for(const hunk of patch.hunks){
    const start=index(hunk.oldStart,hunk.oldCount);
    if(start+hunk.oldCount>source.length)throw invalid();
    let cursor=start;
    // Check every hunk against the same base before trusting its selected subset.
    for(const line of hunk.lines){
      if(line.kind!=='add'&&source[cursor++]!==line.text)throw invalid();
    }
    if(!ids.has(hunk.id))continue;
    content.push(...source.slice(pos,start));
    for(const line of hunk.lines)if(line.kind!=='remove')content.push(line.text);
    pos=cursor;applied.push(hunk.id);
  }
  content.push(...source.slice(pos));
  const text=content.length?content.join('\n')+'\n':'';
  textLines(text);
  const baseSha256=digest(base),resultSha256=digest(text);
  return {text,baseSha256,resultSha256,hunks:applied,decisionDigest:digest(JSON.stringify(
    [patch.path,patch.patchSha256,baseSha256,resultSha256,applied]))};
}
