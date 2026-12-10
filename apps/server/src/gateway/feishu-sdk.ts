import {Client,Domain,withTenantToken,type HttpInstance,type HttpRequestOptions} from '@larksuiteoapi/node-sdk';
import {isDeepStrictEqual} from 'node:util';

type ReplyBody={msg_type:string;reply_in_thread:true;content:string;uuid:string};
type BoundedPost=(url:string,headers:Record<string,string>,data:object)=>Promise<unknown>;
const unconfirmed=()=>Error('渠道状态发送未确认');
const denied=async():Promise<never>=>{throw unconfirmed();};
const discard=()=>{};

/** Called only from the opted-in server sender, after admission against the current installation. */
export async function sendFeishuSdkReply(appId:string,tenantToken:string,path:string,body:ReplyBody,post:BoundedPost){
  const parent=/^\/open-apis\/im\/v1\/messages\/(om_[A-Za-z0-9_-]{2,96})\/reply$/.exec(path)?.[1];
  if(!parent||!tenantToken||Buffer.byteLength(JSON.stringify(body),'utf8')>30_000)throw unconfirmed();
  const url='https://open.feishu.cn'+path,authorization='Bearer '+tenantToken;
  let dispatched=false;
  // Each SDK call gets exactly one permitted wire operation. No default Axios transport,
  // token endpoint, redirect, proxy option or retry can widen that operation.
  const transport:HttpInstance={
    async request<T,R=T,D=unknown>(options:HttpRequestOptions<D>):Promise<R>{
      if(dispatched||options.method!=='POST'||options.url!==url||Object.keys(options.params??{}).length||
        options.headers?.Authorization!==authorization||options.data===null||typeof options.data!=='object'||
        !isDeepStrictEqual(options.data,body))throw unconfirmed();
      dispatched=true;
      // Only the approved header is forwarded, never SDK defaults or unreviewed request options.
      return await post(options.url,{authorization},options.data) as R;
    },
    get:denied,delete:denied,head:denied,options:denied,post:denied,put:denied,patch:denied,
  };
  try{
    const client=new Client({appId,domain:Domain.Feishu,disableTokenCache:true,httpInstance:transport,
      // The SDK requires a credential provider at construction. A pre-issued token is our
      // only credential; even a future SDK attempt to mint a new assertion must fail closed.
      clientAssertionProvider:{retrieveToken:denied},logger:{trace:discard,debug:discard,info:discard,warn:discard,error:discard}});
    return await client.im.v1.message.reply({path:{message_id:parent},data:body},withTenantToken(tenantToken));
  }catch{throw unconfirmed();} // SDK/provider diagnostics may contain request headers or card data.
}
