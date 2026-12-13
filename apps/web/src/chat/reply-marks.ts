/**
 * A small, inert presentation layer for confirmed reply text only.
 * Offsets use DOM (UTF-16) units. The body, delimiters and all intervening
 * whitespace together stay byte-for-byte equal to the reviewed source.
 */
type ReplyMark=Readonly<{
  kind:'title'|'bold'|'code'|'block';from:number;start:number;end:number;to:number;language?:string;
}>;

export function replyMarks(text:string):ReplyMark[]{
  if(!text||text.length>32000||!/[`*#~]/.test(text))return [];
  const lines=text.split('\n');
  if(lines.length>768)return [];
  const marks:ReplyMark[]=[];
  let pos=0,blocks=0;
  let fence:{from:number;start:number;token:string;language:string}|undefined;
  for(const source of lines){
    const offset=pos;
    pos+=source.length+1;
    const line=source.endsWith('\r')?source.slice(0,-1):source;
    if(fence){
      if(line.trim()===fence.token){
        let end=offset;
        if(end>fence.start&&text[end-1]==='\n')end--;
        if(end>fence.start&&text[end-1]==='\r')end--;
        if(end===fence.start)return [];
        marks.push({kind:'block',from:fence.from,start:fence.start,end,to:offset+line.length,language:fence.language});
        fence=undefined;
      }
      continue;
    }
    if(/^\s*(?:`{3,}|~{3,})/.test(line)){
      const start=/^ {0,3}(```|~~~)[ \t]*([a-zA-Z0-9+#_.-]{0,24})[ \t]*$/.exec(line);
      if(!start||++blocks>16)return [];
      fence={from:offset,start:pos,token:start[1]!,language:start[2]!};
      continue;
    }
    const heading=/^(#{1,4}[ \t]+)\S/.exec(line);
    if(heading&&line.length<=160){
      marks.push({kind:'title',from:offset,start:offset+heading[1]!.length,end:offset+line.length,to:offset+line.length});
    }else{
      // Delimiters cannot cross another delimiter or a line. Escaped or
      // nested syntax stays literal. No HTML, URLs, images or CSS from input.
      const inline=/(?<![\\`*])(?:`([^`\r\n]{1,384})`|\*\*([^*`\r\n]{1,384})\*\*)(?![`*])/g;
      let m:RegExpExecArray|null;
      while((m=inline.exec(line))){
        const from=offset+m.index,to=from+m[0].length,size=m[1]?1:2;
        marks.push({kind:m[1]?'code':'bold',from,start:from+size,end:to-size,to});
        if(marks.length>160)return [];
      }
    }
    if(marks.length>160)return [];
  }
  return fence?[]:marks;
}
