/** Limit a local preview response independently of provider supplied headers. */
export async function readLoopbackJson(response:Response,maxBytes:number){
  const reader=response.body?.getReader();
  if(!reader)throw Error('Empty response');
  let size=0;
  const parts:Uint8Array[]=[];
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>maxBytes)throw Error('Response too large');
      parts.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts))) as unknown;
  }finally{await reader.cancel().catch(()=>{});}
}
