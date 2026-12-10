// Only owner-authored structured labels participate. Never embed arbitrary chat, task prompts,
// tool output or inferred workspace names into a matching service.
type Label=Readonly<{work:string;intent:string;tags:readonly string[]}>;
export function imAssociationLabel(text:string):Label|undefined{
  const split=text.indexOf('\n');
  if(split<0||split>384||!text.slice(split+1).trim())return;
  const m=/^\[rundo-review ([A-Z][A-Z0-9]{1,11}-[1-9][0-9]{0,8}) (fix|build|test|review|document) ([^\]\r\n]+)\]$/.exec(
    text.slice(0,split).replace(/\r$/,''));
  if(!m)return;
  const tags=m[3]!.normalize('NFC').toLowerCase().split(' ');
  if(tags.length<3||tags.length>12||new Set(tags).size!==tags.length||
    tags.some(tag=>!(/^[\p{L}\p{N}][\p{L}\p{N}_.-]{1,23}$/u).test(tag)))return;
  return {work:m[1]!,intent:m[2]!,tags};
}

/** Conservative lexical overlap for a private suggestion, never a calibrated probability or dispatch grant. */
export function chooseImAssociation<T extends {label:Label}>(source:Label,candidates:readonly T[]):T|undefined{
  if(candidates.length>64)return;
  const ranked=candidates.filter(item=>item.label.work===source.work&&item.label.intent===source.intent).map(item=>{
    const overlap=item.label.tags.filter(tag=>source.tags.includes(tag)).length;
    return {item,score:overlap/(new Set([...source.tags,...item.label.tags]).size)};
  }).sort((a,b)=>b.score-a.score);
  const best=ranked[0];
  if(!best||best.score<=0.85||best.score-(ranked[1]?.score??0)<0.15)return;
  return best.item;
}
