const rejected=()=>Error('渠道请求未确认');
export async function writeJson(method:'POST'|'PATCH',url:string,headers:Record<string,string>,body:object,stop?:AbortSignal){
  const response=await fetch(url,{method,headers:{...headers,'content-type':'application/json'},body:JSON.stringify(body),
    redirect:'error',credentials:'omit',cache:'no-store',signal:stop?AbortSignal.any([stop,AbortSignal.timeout(6000)]):AbortSignal.timeout(6000)});
  if(!response.ok||response.redirected||!response.body||!response.headers.get('content-type')?.startsWith('application/json'))
    throw rejected();
  const reader=response.body.getReader(),parts:Uint8Array[]=[];let size=0;
  try{
    for(let i=0;i<128;i++){
      const result=await reader.read();
      if(result.done)return JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(parts,size))) as unknown;
      if((size+=result.value.byteLength)>32_768)throw rejected();
      parts.push(result.value);
    }
    throw rejected();
  }finally{void reader.cancel().catch(()=>{});}
}

export const post=(url:string,headers:Record<string,string>,body:object)=>writeJson('POST',url,headers,body);
