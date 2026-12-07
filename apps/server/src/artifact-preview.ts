const maxCharacters=4000,maxBytes=15*1024;
const fits=(value:unknown)=>{
  const data=JSON.stringify(value);
  return [...data].length<=maxCharacters&&Buffer.byteLength(data)<=maxBytes;
};

export function previewArtifact(id:string,name:string,text:string){
  // Count the serialized card, not just the raw text: escaping and UTF-8 can
  // make a short-looking document exceed the byte limit.
  const originalBytes=Buffer.byteLength(text);
  const initial={v:1,kind:'artifact_preview',name,text,truncated:false,originalBytes};
  if(fits(initial))return initial;
  const pieces=[...text];
  const shape=(length:number)=>({...initial,text:pieces.slice(0,length).join(''),truncated:true,fullRef:'artifact://'+id});
  let low=0,high=Math.min(pieces.length,maxCharacters);
  if(!fits(shape(0)))throw Error('产物元数据超出预览限制');
  while(low<high){
    const mid=Math.ceil((low+high)/2);
    if(fits(shape(mid)))low=mid;
    else high=mid-1;
  }
  return shape(low);
}
