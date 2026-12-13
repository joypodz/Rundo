type Work=Readonly<{id:string;text:string}>;
type Plan={kind:'new'|'choose'}|{kind:'continue';id:string};

/** A local composer preview. This function receives only visible user
 * messages in this topic, never output, task history or tool content.
 * Keep it self-contained for the packaged browser. No execution rights. */
export function planWork(input:string,visible:readonly Work[]):Plan{
  if(!visible.length)return {kind:'new'};
  const clean=(s:string)=>s.slice(0,512).normalize('NFKC').toLowerCase().trim();
  const text=clean(input);
  if(!text||/^(?:请|帮我)?(?:新任务|另外|另起|新开|独立|另一件|换个|换一|重新开始|new (?:task|topic)\b|separate\b)/i.test(text))
    return {kind:'new'};
  const reference=/(?:刚才|上次|上一个|之前的|前面的|接着|继续|同一个|刚刚|这个任务|那个任务|上面的|上面提到|上述|上条|上一条|\b(?:that (?:task|one)|previous|continue|follow[ -]?up)\b)/u.test(text);
  const change=/(?:补充|再(?:加|把|帮|做|改|给|增加|来|看|发|按|用|检查|补)|追加|也(?:要|加|改|把|按|需要)|还(?:要|得|需)|改成|换成|加上|顺便|\b(?:also|instead|append|additionally)\b)/u.test(text);
  const refine=/(?:深入(?:分析|调研|研究)|进一步|能否|是否|是不是|有没有|[吗呢?？]$|\b(?:refine|revisit)\b)/u.test(text);
  // A stable ticket is useful without a cue. A repeated subject or a
  // similar template alone is not evidence that two requests are related.
  const keys=(s:string)=>s.match(/(?:^|[^a-z0-9_.-])([a-z][a-z0-9]{1,11}-[0-9]{1,9})(?![a-z0-9_.-])/g)?.map(k=>k.replace(/^[^a-z]/,''))??[];
  const ids=keys(text);
  if(!reference&&!change&&!refine&&!ids.length)return {kind:'new'};
  const items=visible.slice(-16).map(item=>({id:item.id,text:clean(item.text)}));
  const single=(matches:typeof items):Plan=>matches.length===1?{kind:'continue',id:matches[0]!.id}:{kind:'choose'};
  if(ids.length){
    const matches=items.filter(item=>keys(item.text).some(key=>ids.includes(key)));
    if(matches.length)return new Set(ids).size===1?single(matches):{kind:'choose'};
    return {kind:reference?'choose':'new'};
  }
  const tokens=(s:string)=>{
    const words=s.match(/[a-z][a-z0-9_./-]{3,}|[\p{Script=Han}]+/gu)??[];
    const found=new Set<string>();
    for(const word of words){
      if(/^[a-z]/.test(word)){
        if(!/^(?:this|that|with|from|also|please|previous|task|continue|instead|check|update|more|then|have|make|help|follow)$/.test(word))
          found.add(word);
      }else{
        for(let i=0;i+4<=word.length;i++){
          const part=word.slice(i,i+4);
          if(!/(?:请|刚才|继续|之前|再把|再加|帮我|这个|那个|任务|处理一下|分析一下|顺便|也要|上面|一下|补充)/.test(part))found.add(part);
        }
      }
    }
    return found;
  };
  const wanted=tokens(text);
  const matches=items.filter(item=>Array.from(tokens(item.text)).some(token=>wanted.has(token)));
  if(matches.length)return single(matches);
  // An unqualified reference with one visible conversation is reversible.
  // If several could match, let the owner choose. Never use recency to break a tie.
  if(reference){
    const simple=/^(?:请)?(?:继续|接着|刚才|上条|这个任务|那个任务|上一个|刚刚)(?:之前|刚才|刚刚)?(?:的)?(?:任务|说|做|处理|那件事|下去|吧|写|分析)?[。.!！?？]?$|^(?:please )?continue[.!]?$/u.test(text);
    return simple?single(items):{kind:'choose'};
  }
  if(/^(?:请|帮我)?(?:补充|再加|再把|追加|也要|还有|还要|改成|加上|换成|also\b|instead\b)/.test(text))
    return single(items);
  return {kind:'new'};
}
