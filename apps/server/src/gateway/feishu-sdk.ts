import {Client,Domain,withTenantToken,type HttpInstance,type HttpRequestOptions} from '@larksuiteoapi/node-sdk';
import {isDeepStrictEqual} from 'node:util';

type ReplyBody={msg_type:string;reply_in_thread:true;content:string;uuid:string};
type BoundedWrite=(url:string,headers:Record<string,string>,data:object)=>Promise<unknown>;
const unconfirmed=()=>Error('渠道状态发送未确认');
const denied=async():Promise<never>=>{throw unconfirmed();};
const discard=()=>{};

/** One approved SDK method on one resource, authenticated only by the pre-issued tenant token. */
function scopedClient(appId:string,tenantToken:string,method:'POST'|'PATCH',url:string,body:object,write:BoundedWrite){
  if(!tenantToken||Buffer.byteLength(JSON.stringify(body),'utf8')>30_000)throw unconfirmed();
  const authorization='Bearer '+tenantToken;
  let dispatched=false;
  // Each SDK call gets exactly one permitted wire operation. No default Axios transport,
  // token endpoint, redirect, proxy option or retry can widen that operation.
  const transport:HttpInstance={
    async request<T,R=T,D=unknown>(options:HttpRequestOptions<D>):Promise<R>{
      if(dispatched||options.method!==method||options.url!==url||Object.keys(options.params??{}).length||
        options.headers?.Authorization!==authorization||options.data===null||typeof options.data!=='object'||
        !isDeepStrictEqual(options.data,body))throw unconfirmed();
      dispatched=true;
      return await write(options.url,{authorization},options.data) as R;
    },
    get:denied,delete:denied,head:denied,options:denied,post:denied,put:denied,patch:denied,
  };
  return new Client({appId,domain:Domain.Feishu,disableTokenCache:true,httpInstance:transport,
    // Never issue or rotate credentials merely because the SDK supports doing so.
    clientAssertionProvider:{retrieveToken:denied},logger:{trace:discard,debug:discard,info:discard,warn:discard,error:discard}});
}

export async function sendFeishuSdkReply(appId:string,tenantToken:string,path:string,body:ReplyBody,post:BoundedWrite){
  const parent=/^\/open-apis\/im\/v1\/messages\/(om_[A-Za-z0-9_-]{2,96})\/reply$/.exec(path)?.[1];
  if(!parent)throw unconfirmed();
  try{
    const client=scopedClient(appId,tenantToken,'POST','https://open.feishu.cn'+path,body,post);
    return await client.im.v1.message.reply({path:{message_id:parent},data:body},withTenantToken(tenantToken));
  }catch{throw unconfirmed();} // SDK/provider diagnostics may contain request headers or card data.
}

/** The caller supplies only a durable, provider-confirmed original-thread child (never a user URL). */
export async function patchFeishuSdkCard(appId:string,tenantToken:string,child:string,content:string,patch:BoundedWrite){
  if(!/^om_[-\w]{2,96}$/.test(child))throw unconfirmed();
  const body={content};
  try{
    const client=scopedClient(appId,tenantToken,'PATCH','https://open.feishu.cn/open-apis/im/v1/messages/'+child,body,patch);
    const result=await client.im.v1.message.patch({path:{message_id:child},data:body},withTenantToken(tenantToken));
    // Unlike reply, PATCH confirms code 0 on the addressed child without issuing another message id.
    if(result?.code!==0)throw unconfirmed();
  }catch{throw unconfirmed();}
}
